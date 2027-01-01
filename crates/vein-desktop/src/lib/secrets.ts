import { invoke, isTauri } from "@tauri-apps/api/core";
import { t } from "../i18n/core.ts";

/** Wire shape of a `vein-secret` ciphertext reference (same as the Markdown payload). */
export interface SecretBlockWire {
  v: number;
  id: string;
  alg: string;
  nonce: string;
  ciphertext: string;
}

/** Serialized `KeyStoreStatus` from the core secret module (snake_case fields). */
export interface SecretKeyStatusWire {
  initialized: boolean;
  fingerprint?: string | null;
  protection?: string | null;
  secrets_count?: number | null;
  created_at?: string | null;
  rotated_at?: string | null;
}

export function nativeSecretBackendAvailable(): boolean {
  return isTauri();
}

function requireSecretBackend(): void {
  if (!isTauri()) throw new Error(t("加密功能仅在桌面应用中可用"));
}

/** Ensure the per-vault keystore exists and return its current status. */
export async function secretKeyStatus(): Promise<SecretKeyStatusWire> {
  requireSecretBackend();
  return invoke<SecretKeyStatusWire>("secret_key_status");
}

export async function rotateSecretKey(): Promise<SecretKeyStatusWire> {
  requireSecretBackend();
  return invoke<SecretKeyStatusWire>("secret_key_rotate");
}

/** Returns the encrypted `.veinkey` backup payload; null passphrase input is rejected by the backend. */
export async function exportSecretKeyBackup(passphrase: string): Promise<string> {
  requireSecretBackend();
  return invoke<string>("secret_key_export", { passphrase });
}

export async function importSecretKeyBackup(
  backup: string,
  passphrase: string,
): Promise<SecretKeyStatusWire> {
  requireSecretBackend();
  return invoke<SecretKeyStatusWire>("secret_key_import", { backup, passphrase });
}

/** Encrypt a value and register it in the keystore. Returns the ciphertext reference only. */
export async function createSecret(
  display: string,
  plaintext: string,
): Promise<SecretBlockWire> {
  requireSecretBackend();
  return invoke<SecretBlockWire>("secret_create", { display, plaintext });
}

/** Decrypt for the in-app edit popup; never write the returned plaintext into Markdown. */
export async function decryptSecret(block: SecretBlockWire): Promise<string> {
  requireSecretBackend();
  return invoke<string>("secret_decrypt", { block });
}

/** Re-encrypt an existing secret in place and return the new ciphertext reference. */
export async function updateSecret(
  block: SecretBlockWire,
  plaintext: string,
): Promise<SecretBlockWire> {
  requireSecretBackend();
  return invoke<SecretBlockWire>("secret_update", { block, plaintext });
}

/** Remove the keystore entry when the user unencrypts a field. */
export async function removeSecret(id: string): Promise<void> {
  requireSecretBackend();
  return invoke<void>("secret_remove", { id });
}

/**
 * After a successful note save, retire keystore entries for unencrypted fields.
 * The backend scans persisted notes and only deletes ids that are no longer
 * referenced by any inline or legacy secret field. Returns the ids that were
 * confirmed unreferenced and cleared from the keystore (or absent already).
 */
export async function pruneUnreferencedSecrets(ids: string[]): Promise<string[]> {
  requireSecretBackend();
  return invoke<string[]>("secret_prune", { ids });
}
