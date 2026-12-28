use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use fs4::fs_std::FileExt;

use crate::error::{CoreError, Result, io_context};

static PROCESS_LOCKS: OnceLock<Mutex<HashMap<PathBuf, &'static FairGate>>> = OnceLock::new();

/// FIFO gate for same-process contenders. A plain `Mutex` is not fair: a
/// stream of short readers can repeatedly reacquire it while a writer waits,
/// producing avoidable `BUSY` errors under mixed load.
struct FairGate {
    state: Mutex<GateState>,
    changed: Condvar,
}

struct GateState {
    locked: bool,
    next_ticket: u64,
    waiters: VecDeque<u64>,
}

impl FairGate {
    fn new() -> Self {
        Self {
            state: Mutex::new(GateState {
                locked: false,
                next_ticket: 0,
                waiters: VecDeque::new(),
            }),
            changed: Condvar::new(),
        }
    }
}

struct ProcessGuard {
    gate: &'static FairGate,
}

fn acquire_process(
    gate: &'static FairGate,
    deadline: Instant,
    busy_message: &str,
) -> Result<ProcessGuard> {
    let mut state = gate
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let ticket = state.next_ticket;
    state.next_ticket = state.next_ticket.wrapping_add(1);
    state.waiters.push_back(ticket);
    loop {
        if !state.locked && state.waiters.front() == Some(&ticket) {
            state.locked = true;
            state.waiters.pop_front();
            return Ok(ProcessGuard { gate });
        }
        let now = Instant::now();
        if now >= deadline {
            if let Some(position) = state.waiters.iter().position(|queued| *queued == ticket) {
                state.waiters.remove(position);
            }
            // Removing a timed-out front waiter can expose the next waiter
            // while the gate is free; wake it instead of leaving it asleep.
            if !state.locked {
                gate.changed.notify_all();
            }
            return Err(CoreError::busy(busy_message.to_string()));
        }
        let (next, _) = gate
            .changed
            .wait_timeout(state, deadline - now)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state = next;
    }
}

/// Non-waiting counterpart of `acquire_process`. It never joins the waiter
/// queue, so an opportunistic caller cannot delay a queued writer or search.
fn try_acquire_process(gate: &'static FairGate) -> Option<ProcessGuard> {
    let mut state = gate
        .state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.locked || !state.waiters.is_empty() {
        return None;
    }
    state.locked = true;
    Some(ProcessGuard { gate })
}

impl Drop for ProcessGuard {
    fn drop(&mut self) {
        let mut state = self
            .gate
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.locked = false;
        // Wake the whole queue so the new front waiter can proceed.
        self.gate.changed.notify_all();
    }
}

fn process_gate(key: &Path) -> &'static FairGate {
    let map_mutex = PROCESS_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map_mutex.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(existing) = map.get(key) {
        return existing;
    }
    // One tiny leaked gate per vault path per process is intentional: these
    // live for the process lifetime, so guard references stay 'static without
    // a self-referential struct or unsafe code.
    let leaked: &'static FairGate = Box::leak(Box::new(FairGate::new()));
    map.insert(key.to_path_buf(), leaked);
    leaked
}

pub fn vault_lock_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".vein").join("locks").join("vault.lock")
}

/// Separate from the vault lock so search/index maintenance does not block
/// Markdown writes and note reads.
pub fn index_lock_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".vein").join("locks").join("index.lock")
}

const VAULT_PROCESS_BUSY: &str = "vault is busy (another note operation in this process holds the write lock); retry with backoff";
const VAULT_CROSS_PROCESS_BUSY: &str =
    "vault is busy (another note process holds the write lock); retry with backoff";
const INDEX_PROCESS_BUSY: &str = "index cache is busy (another search or index operation in this process holds the index lock); retry with backoff";
const INDEX_CROSS_PROCESS_BUSY: &str =
    "index cache is busy (another process holds the index lock); retry with backoff";

/// Short-lived advisory lock: in-process FIFO mutex first, then a
/// cross-process file lock. `VaultLock::acquire` guards Markdown mutations at
/// `<vault>/.vein/locks/vault.lock`; `acquire_index` guards derived index
/// cache maintenance at `<vault>/.vein/locks/index.lock`.
pub struct VaultLock {
    _process_guard: ProcessGuard,
    file: File,
}

impl VaultLock {
    pub fn acquire(vault_root: &Path, timeout_ms: u64) -> Result<Self> {
        Self::acquire_at(
            &vault_lock_path(vault_root),
            timeout_ms,
            VAULT_PROCESS_BUSY,
            VAULT_CROSS_PROCESS_BUSY,
        )
    }

    /// Acquire the index-only lock. Never hold this while waiting for the
    /// vault lock; writers release the vault lock before post-write indexing.
    pub fn acquire_index(vault_root: &Path, timeout_ms: u64) -> Result<Self> {
        Self::acquire_at(
            &index_lock_path(vault_root),
            timeout_ms,
            INDEX_PROCESS_BUSY,
            INDEX_CROSS_PROCESS_BUSY,
        )
    }

    /// Try to take the index lock without queueing or waiting.
    ///
    /// Used for opportunistic post-write cache refresh: if another writer or
    /// search already owns the lock, the Markdown commit is returned with
    /// `index_deferred` instead of making the writer queue behind — or ahead
    /// of — a search and lengthening both requests.
    pub fn try_acquire_index(vault_root: &Path) -> Result<Option<Self>> {
        let lock_path = index_lock_path(vault_root);
        let gate = process_gate(&lock_path);
        let Some(process_guard) = try_acquire_process(gate) else {
            return Ok(None);
        };
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| io_context("failed to create lock dir", err))?;
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|err| io_context("failed to open lock file", err))?;
        match file.try_lock_exclusive() {
            Ok(true) => Ok(Some(Self {
                _process_guard: process_guard,
                file,
            })),
            Ok(false) => Ok(None),
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => Ok(None),
            Err(err) => Err(io_context("failed to acquire lock", err)),
        }
    }

    fn acquire_at(
        lock_path: &Path,
        timeout_ms: u64,
        process_busy: &str,
        cross_process_busy: &str,
    ) -> Result<Self> {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(1));
        let gate = process_gate(lock_path);
        // Timed in-process acquisition: a second thread in this process must
        // observe BUSY after the timeout, not block forever on the Mutex.
        let process_guard = acquire_process(gate, deadline, process_busy)?;
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| io_context("failed to create lock dir", err))?;
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock_path)
            .map_err(|err| io_context("failed to open lock file", err))?;
        loop {
            match file.try_lock_exclusive() {
                Ok(true) => {
                    return Ok(Self {
                        _process_guard: process_guard,
                        file,
                    });
                }
                Ok(false) => {}
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(err) => {
                    return Err(io_context("failed to acquire lock", err));
                }
            }
            if Instant::now() >= deadline {
                return Err(CoreError::busy(cross_process_busy.to_string()));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for VaultLock {
    fn drop(&mut self) {
        // File lock releases before the in-process mutex guard drops.
        let _ = FileExt::unlock(&self.file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn waiters(gate: &'static FairGate) -> usize {
        gate.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .waiters
            .len()
    }

    fn wait_until(condition: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !condition() {
            assert!(Instant::now() < deadline, "condition not reached in time");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    #[test]
    fn process_gate_wakes_waiters_in_fifo_order() {
        let gate: &'static FairGate = Box::leak(Box::new(FairGate::new()));
        let held = acquire_process(
            gate,
            Instant::now() + Duration::from_secs(2),
            VAULT_PROCESS_BUSY,
        )
        .unwrap();
        let (first_tx, first_rx) = mpsc::channel();
        let first = std::thread::spawn(move || {
            let guard = acquire_process(
                gate,
                Instant::now() + Duration::from_secs(2),
                VAULT_PROCESS_BUSY,
            )
            .unwrap();
            first_tx.send(1).unwrap();
            std::thread::sleep(Duration::from_millis(20));
            drop(guard);
        });
        wait_until(|| waiters(gate) == 1);
        let (second_tx, second_rx) = mpsc::channel();
        let second = std::thread::spawn(move || {
            let guard = acquire_process(
                gate,
                Instant::now() + Duration::from_secs(2),
                VAULT_PROCESS_BUSY,
            )
            .unwrap();
            second_tx.send(2).unwrap();
            drop(guard);
        });
        wait_until(|| waiters(gate) == 2);
        drop(held);
        assert_eq!(first_rx.recv_timeout(Duration::from_secs(2)).unwrap(), 1);
        assert_eq!(second_rx.recv_timeout(Duration::from_secs(2)).unwrap(), 2);
        first.join().unwrap();
        second.join().unwrap();
    }

    #[test]
    fn timed_out_waiter_does_not_block_the_next_in_line() {
        let gate: &'static FairGate = Box::leak(Box::new(FairGate::new()));
        let held = acquire_process(
            gate,
            Instant::now() + Duration::from_secs(2),
            VAULT_PROCESS_BUSY,
        )
        .unwrap();
        let (timed_out, timeout_seen) = mpsc::channel();
        let waiter = std::thread::spawn(move || {
            let err = match acquire_process(
                gate,
                Instant::now() + Duration::from_millis(40),
                VAULT_PROCESS_BUSY,
            ) {
                Ok(_) => panic!("waiter must time out while gate is held"),
                Err(err) => err,
            };
            timed_out.send(err.code).unwrap();
        });
        wait_until(|| waiters(gate) == 1);
        timeout_seen.recv_timeout(Duration::from_secs(2)).unwrap();
        waiter.join().unwrap();
        assert_eq!(waiters(gate), 0);
        let (sent, received) = mpsc::channel();
        let next = std::thread::spawn(move || {
            let guard = acquire_process(
                gate,
                Instant::now() + Duration::from_secs(2),
                VAULT_PROCESS_BUSY,
            )
            .unwrap();
            sent.send(()).unwrap();
            drop(guard);
        });
        wait_until(|| waiters(gate) == 1);
        drop(held);
        received.recv_timeout(Duration::from_secs(2)).unwrap();
        next.join().unwrap();
    }
}
