import assert from "node:assert/strict";
import { test } from "node:test";
import { decryptBackup, encryptBackup, isEncryptedBackup } from "../src/lib/encrypted-backup.ts";

const data = { app: "personal-assistant-app", version: 1, memos: [{ title: "개인 메모 🔒" }], events: [], workItems: [] };
const password = "example-only backup phrase";

test("encrypted JSON restores exact Unicode data and does not expose the plaintext", async () => {
  const envelope = await encryptBackup(data, password);
  assert.equal(isEncryptedBackup(data), false);
  assert.equal(isEncryptedBackup(envelope), true);
  assert.doesNotMatch(JSON.stringify(envelope), /개인 메모/);
  assert.deepEqual(await decryptBackup(JSON.parse(JSON.stringify(envelope)), password), data);
});

test("rejects wrong passwords, altered ciphertext, and unsupported versions", async () => {
  const envelope = await encryptBackup(data, password);
  const corrupted = (envelope.ciphertext[0] === "A" ? "B" : "A") + envelope.ciphertext.slice(1);
  await assert.rejects(decryptBackup(envelope, "definitely wrong password"));
  await assert.rejects(decryptBackup({ ...envelope, ciphertext: corrupted }, password));
  await assert.rejects(decryptBackup({ ...envelope, version: 2 }, password));
});

test("new exports receive independent salts and IVs", async () => {
  const a = await encryptBackup(data, password);
  const b = await encryptBackup(data, password);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  await assert.rejects(encryptBackup(data, "short"));
});
