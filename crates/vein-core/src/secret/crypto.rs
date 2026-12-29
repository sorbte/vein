use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use ring::aead::{Aad, CHACHA20_POLY1305, LessSafeKey, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use zeroize::Zeroizing;

use crate::error::{CoreError, Result};

pub(crate) const KEY_LEN: usize = 32;
pub(crate) const NONCE_LEN: usize = 12;
#[cfg(windows)]
const KEYSTORE_KEY_SCHEME_WINDOWS: &str = "windows-dpapi";
#[cfg(not(windows))]
const KEYSTORE_KEY_SCHEME_DEVICE_FILE: &str = "device-file";
#[cfg(windows)]
const KEYSTORE_KEY_ENTROPY: &[u8] = b"vein.secrets.keystore.v1";
#[cfg(not(windows))]
const DEVICE_KEY_AAD: &[u8] = b"vein.secrets.device-key.v1";

pub(crate) fn random_array<const N: usize>() -> Result<[u8; N]> {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; N];
    rng.fill(&mut bytes)
        .map_err(|_| CoreError::internal("secure random number generator failed"))?;
    Ok(bytes)
}

pub(crate) fn random_key() -> Result<Zeroizing<[u8; KEY_LEN]>> {
    Ok(Zeroizing::new(random_array::<KEY_LEN>()?))
}

pub(crate) fn random_nonce() -> Result<[u8; NONCE_LEN]> {
    random_array::<NONCE_LEN>()
}

pub(crate) fn seal(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>> {
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key)
        .map_err(|_| CoreError::internal("failed to initialize secret encryption key"))?;
    let key = LessSafeKey::new(unbound);
    let mut out = plaintext.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(*nonce),
        Aad::from(aad),
        &mut out,
    )
    .map_err(|_| CoreError::internal("failed to encrypt secret content"))?;
    Ok(out)
}

pub(crate) fn open(
    key: &[u8; KEY_LEN],
    nonce: &[u8; NONCE_LEN],
    aad: &[u8],
    ciphertext: &[u8],
) -> Result<Vec<u8>> {
    let unbound = UnboundKey::new(&CHACHA20_POLY1305, key)
        .map_err(|_| CoreError::internal("failed to initialize secret encryption key"))?;
    let key = LessSafeKey::new(unbound);
    let mut in_out = ciphertext.to_vec();
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(*nonce),
            Aad::from(aad),
            &mut in_out,
        )
        .map_err(|_| {
            CoreError::invalid_input("secret ciphertext failed authentication or has a wrong key")
        })?;
    Ok(plaintext.to_vec())
}

pub(crate) fn block_aad(version: u32, id: &str, alg: &str) -> Vec<u8> {
    format!("vein-secret:v{version}:id={id}:alg={alg}").into_bytes()
}

pub(crate) fn wrap_aad(version: u32, id: &str) -> Vec<u8> {
    format!("vein-secret-key:v{version}:id={id}").into_bytes()
}

pub(crate) fn encode_blob(nonce: &[u8; NONCE_LEN], ciphertext: &[u8]) -> String {
    let mut blob = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    blob.extend_from_slice(nonce);
    blob.extend_from_slice(ciphertext);
    BASE64.encode(blob)
}

pub(crate) fn decode_blob(blob: &str) -> Result<(Vec<u8>, Vec<u8>)> {
    let bytes = BASE64
        .decode(blob.trim())
        .map_err(|_| CoreError::invalid_input("secret payload is not valid base64"))?;
    if bytes.len() <= NONCE_LEN + 16 {
        return Err(CoreError::invalid_input(
            "secret payload is too short to contain a nonce and authentication tag",
        ));
    }
    let (nonce, ciphertext) = bytes.split_at(NONCE_LEN);
    Ok((nonce.to_vec(), ciphertext.to_vec()))
}

pub(crate) fn decode_nonce(encoded: &str) -> Result<[u8; NONCE_LEN]> {
    let bytes = BASE64
        .decode(encoded.trim())
        .map_err(|_| CoreError::invalid_input("secret nonce is not valid base64"))?;
    bytes
        .try_into()
        .map_err(|_| CoreError::invalid_input("secret nonce must be 12 bytes"))
}

pub(crate) fn key_fingerprint(key: &[u8; KEY_LEN]) -> String {
    let hash = blake3::keyed_hash(key, b"vein.secrets.keystore.fingerprint.v1");
    let hex = hash.to_hex();
    format!("MK-{}", hex[..12].to_ascii_uppercase())
}

pub(crate) fn unprotect_key(
    scheme: &str,
    blob: &str,
    keystore_path: &Path,
    expected_fingerprint: &str,
) -> Result<Zeroizing<[u8; KEY_LEN]>> {
    let bytes = Zeroizing::new(platform_protect::unprotect(scheme, blob, keystore_path)?);
    let key: [u8; KEY_LEN] = bytes
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::internal("secret keystore key has an invalid length"))?;
    let key = Zeroizing::new(key);
    if key_fingerprint(&key) != expected_fingerprint {
        return Err(CoreError::internal(
            "secret keystore fingerprint does not match the protected key",
        ));
    }
    Ok(key)
}

#[cfg(windows)]
mod platform_protect {
    use std::path::Path;
    use std::ptr;

    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64;
    use windows_sys::Win32::Foundation::{GetLastError, LocalFree};
    use windows_sys::Win32::Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    };
    use zeroize::Zeroize;

    use super::{KEYSTORE_KEY_ENTROPY, KEYSTORE_KEY_SCHEME_WINDOWS};
    use crate::error::{CoreError, Result};

    pub(super) fn protect(plain: &[u8], _path: &Path) -> Result<(String, String)> {
        let data = CRYPT_INTEGER_BLOB {
            cbData: plain.len() as u32,
            pbData: plain.as_ptr() as *mut u8,
        };
        let entropy = CRYPT_INTEGER_BLOB {
            cbData: KEYSTORE_KEY_ENTROPY.len() as u32,
            pbData: KEYSTORE_KEY_ENTROPY.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &data,
                ptr::null(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(CoreError::internal(format!(
                "Windows DPAPI failed to protect the secret keystore key (error {})",
                unsafe { GetLastError() }
            )));
        }
        let blob =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        unsafe {
            LocalFree(output.pbData as _);
        }
        Ok((KEYSTORE_KEY_SCHEME_WINDOWS.to_string(), BASE64.encode(blob)))
    }

    pub(super) fn unprotect(scheme: &str, blob: &str, _path: &Path) -> Result<Vec<u8>> {
        if scheme != KEYSTORE_KEY_SCHEME_WINDOWS {
            return Err(CoreError::internal(
                "secret keystore uses an unsupported key protection scheme",
            ));
        }
        let mut protected = BASE64
            .decode(blob.trim())
            .map_err(|_| CoreError::internal("secret keystore key is not valid base64"))?;
        let data = CRYPT_INTEGER_BLOB {
            cbData: protected.len() as u32,
            pbData: protected.as_mut_ptr(),
        };
        let entropy = CRYPT_INTEGER_BLOB {
            cbData: KEYSTORE_KEY_ENTROPY.len() as u32,
            pbData: KEYSTORE_KEY_ENTROPY.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &data,
                ptr::null_mut(),
                &entropy,
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(CoreError::internal(format!(
                "Windows DPAPI could not unlock the secret keystore key (error {})",
                unsafe { GetLastError() }
            )));
        }
        let blob =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        unsafe {
            LocalFree(output.pbData as _);
        }
        protected.zeroize();
        Ok(blob)
    }
}

#[cfg(not(windows))]
mod platform_protect {
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    use zeroize::Zeroizing;

    use super::{
        DEVICE_KEY_AAD, KEY_LEN, KEYSTORE_KEY_SCHEME_DEVICE_FILE, NONCE_LEN, decode_blob,
        encode_blob, open, random_array, seal,
    };
    use crate::error::{CoreError, Result};

    fn device_key_path(keystore_path: &Path) -> PathBuf {
        keystore_path.with_extension("devicekey")
    }

    fn parse_device_key(bytes: Vec<u8>) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        let key: [u8; KEY_LEN] = bytes
            .as_slice()
            .try_into()
            .map_err(|_| CoreError::internal("device key file has an invalid length"))?;
        Ok(Zeroizing::new(key))
    }

    /// Read an existing device key without creating files; used by read-only
    /// keystore opens so inspecting status never has a write side effect.
    fn load_device_key(path: &Path) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        let bytes = fs::read(path)
            .map_err(|_| CoreError::internal("device key file is missing or unreadable"))?;
        parse_device_key(bytes)
    }

    fn load_or_create_device_key(keystore_path: &Path) -> Result<Zeroizing<[u8; KEY_LEN]>> {
        let path = device_key_path(keystore_path);
        if let Ok(bytes) = fs::read(&path) {
            return parse_device_key(bytes);
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| CoreError::internal("failed to create the keystore directory"))?;
        }
        let key = random_array::<KEY_LEN>()?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        match options.open(&path) {
            Ok(mut file) => {
                file.write_all(&key)
                    .map_err(|_| CoreError::internal("failed to write the device key file"))?;
                file.sync_all()
                    .map_err(|_| CoreError::internal("failed to sync the device key file"))?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let bytes = fs::read(&path)
                    .map_err(|_| CoreError::internal("failed to read the device key file"))?;
                return parse_device_key(bytes);
            }
            Err(_) => return Err(CoreError::internal("failed to create the device key file")),
        }
        Ok(Zeroizing::new(key))
    }

    pub(super) fn unprotect(scheme: &str, blob: &str, keystore_path: &Path) -> Result<Vec<u8>> {
        if scheme != KEYSTORE_KEY_SCHEME_DEVICE_FILE {
            return Err(CoreError::internal(
                "secret keystore uses an unsupported key protection scheme",
            ));
        }
        let device = load_device_key(&device_key_path(keystore_path))?;
        let (nonce, ciphertext) = decode_blob(blob)?;
        let nonce: [u8; NONCE_LEN] = nonce
            .as_slice()
            .try_into()
            .map_err(|_| CoreError::internal("device-wrapped key nonce is invalid"))?;
        open(&device, &nonce, DEVICE_KEY_AAD, &ciphertext)
    }

    pub(super) fn protect_with_path(
        plain: &[u8],
        keystore_path: &Path,
    ) -> Result<(String, String)> {
        let device = load_or_create_device_key(keystore_path)?;
        let nonce = random_array::<NONCE_LEN>()?;
        let ciphertext = seal(&device, &nonce, DEVICE_KEY_AAD, plain)?;
        Ok((
            KEYSTORE_KEY_SCHEME_DEVICE_FILE.to_string(),
            encode_blob(&nonce, &ciphertext),
        ))
    }
}

#[cfg(not(windows))]
pub(crate) fn protect_for_path(
    master: &[u8; KEY_LEN],
    keystore_path: &Path,
) -> Result<(String, String)> {
    platform_protect::protect_with_path(master.as_slice(), keystore_path)
}

#[cfg(windows)]
pub(crate) fn protect_for_path(
    master: &[u8; KEY_LEN],
    keystore_path: &Path,
) -> Result<(String, String)> {
    platform_protect::protect(master.as_slice(), keystore_path)
}
