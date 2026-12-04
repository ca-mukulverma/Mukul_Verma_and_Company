import assert from "node:assert/strict";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Portal passwords at rest (src/lib/secret-box.ts, docs/GSTR9.md §5).
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const box = await jiti.import(path.join(root, "src/lib/secret-box.ts"));

const withKey = (k, fn) => {
  const before = process.env.CREDENTIALS_KEY;
  if (k === undefined) delete process.env.CREDENTIALS_KEY;
  else process.env.CREDENTIALS_KEY = k;
  try {
    return fn();
  } finally {
    if (before === undefined) delete process.env.CREDENTIALS_KEY;
    else process.env.CREDENTIALS_KEY = before;
  }
};

test("without a key, passwords stay as typed", () =>
  withKey(undefined, () => {
    assert.equal(box.keyMissing(), true);
    assert.equal(box.seal("Gst@1234"), "Gst@1234");
    assert.equal(box.unseal("Gst@1234"), "Gst@1234");
  }));

test("with a key, a password is encrypted and reads back", () =>
  withKey(randomBytes(32).toString("base64"), () => {
    const a = box.seal("Gst@1234 ₹ pass");
    const b = box.seal("Gst@1234 ₹ pass");
    assert.ok(box.isSealed(a));
    assert.notEqual(a, b, "a fresh IV each time");
    assert.ok(!a.includes("Gst@1234"));
    assert.equal(box.unseal(a), "Gst@1234 ₹ pass");
    // Fits the column for the longest password staff can type
    assert.ok(box.seal("x".repeat(100)).length <= 255);
    // Old plain values still read; sealing twice doesn't wrap
    assert.equal(box.unseal("plain"), "plain");
    assert.equal(box.seal(a), a);
    assert.deepEqual(box.unsealPassword({ id: 1, password: a }), { id: 1, password: "Gst@1234 ₹ pass" });
  }));

test("a changed value or the wrong key is refused", () => {
  const sealed = withKey(randomBytes(32).toString("base64"), () => box.seal("secret"));
  withKey(randomBytes(32).toString("base64"), () => assert.throws(() => box.unseal(sealed)));
  withKey(undefined, () => assert.throws(() => box.unseal(sealed), /CREDENTIALS_KEY/));
  withKey("short", () => assert.throws(() => box.seal("x"), /32 bytes/));
});
