import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { calendarKey, makePkce, sameState, seal, unseal } from "../src/lib/calendar-session.ts";

const key = randomBytes(32);
test("calendar session is encrypted, integrity checked and purpose-bound", () => {
  const input = { refreshToken: "test-token-not-visible", calendarId: "private-calendar", expiresAt: 2000 };
  const packed = seal(input, key, "session");
  assert.ok(!Buffer.from(packed, "base64url").includes(Buffer.from(input.refreshToken)));
  assert.deepEqual(unseal(packed, key, "session", 1000), input);
  assert.equal(unseal(packed, key, "state", 1000), null);
  assert.equal(unseal(packed, randomBytes(32), "session", 1000), null);
  const altered = Buffer.from(packed, "base64url");
  altered[altered.length - 2] ^= 1;
  assert.equal(unseal(altered.toString("base64url"), key, "session", 1000), null);
  assert.equal(unseal(packed, key, "session", 2000), null);
});
test("only strong, properly encoded deployment keys are accepted", () => {
  assert.deepEqual(calendarKey(key.toString("base64url")), key);
  for (const invalid of [undefined, "not-a-key", key.toString("hex"), "+".repeat(43)]) {
    assert.equal(calendarKey(invalid), null);
  }
});
test("OAuth CSRF state and PKCE are unpredictable and bound to the flow", () => {
  const a = makePkce("previous-calendar");
  const b = makePkce();
  assert.notEqual(a.state, b.state);
  assert.notEqual(a.verifier, b.verifier);
  assert.equal(a.previousCalendarId, "previous-calendar");
  assert.equal(a.challenge, createHash("sha256").update(a.verifier).digest("base64url"));
  assert.equal(sameState(a.state, a.state), true);
  assert.equal(sameState(a.state, b.state), false);
  assert.equal(sameState(a.state, "é".repeat(a.state.length)), false);
  assert.equal(sameState(a.state, null), false);
});
