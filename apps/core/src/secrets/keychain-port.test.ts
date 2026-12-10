import { expect, test } from "bun:test";
import { inspect } from "node:util";

import { MemoryKeychain } from "./keychain-fake.ts";
import { credentialRef, credentialStatus, ScopedKeychain } from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

const ref = credentialRef("cred_00000000000000000000000001");
const value = () => SecretValue.fromText("synthetic-only-value");

test("opaque value cannot serialize or expose its buffer through inspection", () => {
  const secret = value();
  let copy: Uint8Array | undefined;
  secret.use((bytes) => {
    copy = bytes;
  });
  expect(copy?.every((byte) => byte === 0)).toBe(true);
  expect(() => JSON.stringify(secret)).toThrow("secret_serialization_forbidden");
  expect(inspect(secret)).toBe("[secret]");
  expect(Bun.inspect(secret)).toBe("[secret]");
  expect(Object.keys(secret)).toEqual([]);
  expect(() =>
    secret.use(() => {
      throw new Error("consumer_failure");
    }),
  ).toThrow("consumer_failure");
  secret.dispose();
  expect(() => secret.use(() => undefined)).toThrow("secret_disposed");
});

test("stable create/replace/reconcile/remove does not claim provider validity", () => {
  const backend = new MemoryKeychain();
  const keychain = new ScopedKeychain(backend, () => true);
  const first = value();
  const replacement = SecretValue.fromText("synthetic-replacement");
  expect(keychain.reconcile(ref)).toEqual({ ok: true, value: "absent" });
  expect(credentialStatus(keychain.create(ref, first)).state).toBe("checking");
  expect(keychain.create(ref, first)).toEqual({ ok: false, reason: "conflict" });
  expect(keychain.replace(ref, replacement).ok).toBe(true);
  const read = keychain.read(ref);
  expect(read.ok).toBe(true);
  if (read.ok) {
    expect(read.value.use((bytes) => new TextDecoder().decode(bytes) === "synthetic-replacement")).toBe(true);
    read.value.dispose();
  }
  expect(keychain.reconcile(ref)).toEqual({ ok: true, value: "present" });
  expect(keychain.remove(ref).ok).toBe(true);
  expect(credentialStatus(keychain.read(ref)).state).toBe("not_set");
  expect(keychain.replace(ref, replacement)).toEqual({ ok: false, reason: "not_set" });
  first.dispose();
  replacement.dispose();
  backend.dispose();
});

test.each([false, true])("uncertain creation reconciles by reference (applied=%s)", (applied) => {
  const backend = new MemoryKeychain();
  const keychain = new ScopedKeychain(backend, () => true);
  const secret = value();
  backend.failNext("uncertain", applied);
  expect(keychain.create(ref, secret)).toEqual({ ok: false, reason: "uncertain" });
  expect(keychain.reconcile(ref)).toEqual({ ok: true, value: applied ? "present" : "absent" });
  expect(backend.calls.filter((call) => call.operation === "create")).toHaveLength(1);
  secret.dispose();
  backend.dispose();
});

test("INV-CRED-001 denies unauthorized and foreign lookups without consulting storage", () => {
  const backend = new MemoryKeychain();
  let allowed = false;
  const keychain = new ScopedKeychain(backend, () => allowed);
  const secret = value();
  expect(keychain.create(ref, secret)).toEqual({ ok: false, reason: "not_permitted" });
  allowed = true;
  expect(keychain.read({ ...ref, account: "cred_00000000000000000000000002" }).ok).toBe(false);
  expect(keychain.read({ ...ref, credentialId: "cred_invalid" }).ok).toBe(false);
  expect(backend.calls).toHaveLength(0);
  backend.failNext("keychain_denied");
  expect(credentialStatus(keychain.read(ref))).toEqual({
    state: "keychain_denied",
    signal: "banner",
    validation: "unavailable",
  });
  secret.dispose();
  backend.dispose();
});
