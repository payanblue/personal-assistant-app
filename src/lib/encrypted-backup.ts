// The version fixes the algorithms and cost so file metadata cannot lower the
// security level or cause unbounded key derivation work.
export const ENCRYPTED_BACKUP_FORMAT = "personal-assistant-encrypted-backup";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const AAD = encoder.encode(ENCRYPTED_BACKUP_FORMAT + ":1");
const ITERATIONS = 600_000;

type Envelope = { format: typeof ENCRYPTED_BACKUP_FORMAT; version: 1; salt: string; iv: string; ciphertext: string };

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x4000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000));
  }
  return btoa(binary);
}

function decode(value: unknown) {
  if (typeof value !== "string") throw new Error("Invalid encrypted backup");
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function requireWebCrypto() {
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto unavailable");
  return globalThis.crypto;
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, operation: KeyUsage) {
  const { subtle } = requireWebCrypto();
  const secret = await subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    secret, { name: "AES-GCM", length: 256 }, false, [operation]);
}

export function isEncryptedBackup(value: unknown): value is Envelope {
  return !!value && typeof value === "object" && "format" in value && value.format === ENCRYPTED_BACKUP_FORMAT;
}

export async function encryptBackup(value: unknown, password: string): Promise<Envelope> {
  if (password.trim().length < 12) throw new Error("Backup password too short");
  const provider = requireWebCrypto();
  const salt = provider.getRandomValues(new Uint8Array(16));
  const iv = provider.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt, "encrypt");
  const ciphertext = await provider.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD },
    key, encoder.encode(JSON.stringify(value)));
  return { format: ENCRYPTED_BACKUP_FORMAT, version: 1, salt: base64(salt), iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)) };
}

export async function decryptBackup(value: Envelope, password: string): Promise<unknown> {
  if (!isEncryptedBackup(value) || value.version !== 1) throw new Error("Unsupported encrypted backup");
  const salt = decode(value.salt);
  const iv = decode(value.iv);
  const ciphertext = decode(value.ciphertext);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 17) throw new Error("Invalid encrypted backup");
  const key = await derive(password, salt, "decrypt");
  const plaintext = await requireWebCrypto().subtle.decrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, ciphertext);
  return JSON.parse(decoder.decode(plaintext));
}
