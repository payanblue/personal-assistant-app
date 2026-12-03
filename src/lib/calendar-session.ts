import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type CalendarSession = { refreshToken: string; calendarId: string; expiresAt: number };
export type OAuthState = { state: string; verifier: string; previousCalendarId?: string; expiresAt: number };

export function calendarKey(value: string | undefined): Buffer | null {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const key = Buffer.from(value, "base64url");
  return key.length === 32 ? key : null;
}

export function seal(value: object, key: Buffer, purpose: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function unseal<T extends { expiresAt: number }>(
  encoded: string | undefined, key: Buffer, purpose: string, now = Date.now(),
): T | null {
  if (!encoded || encoded.length > 3800 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const packed = Buffer.from(encoded, "base64url");
    if (packed.length <= 28) return null;
    const cipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    cipher.setAAD(Buffer.from(purpose));
    cipher.setAuthTag(packed.subarray(12, 28));
    const value = JSON.parse(Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()]).toString("utf8")) as T;
    return Number.isFinite(value?.expiresAt) && value.expiresAt > now ? value : null;
  } catch {
    return null;
  }
}

export function makePkce(previousCalendarId?: string): OAuthState & { challenge: string } {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { state, verifier, challenge, previousCalendarId, expiresAt: Date.now() + 10 * 60 * 1000 };
}

export function sameState(expected: string, actual: string | null) {
  if (!actual || actual.length !== expected.length) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
