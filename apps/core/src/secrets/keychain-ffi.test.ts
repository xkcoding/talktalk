import { expect, test } from "bun:test";

import { LazyNativeKeychain, type NativeApi, type NativeRef } from "./keychain-ffi.ts";
import { credentialRef, ScopedKeychain } from "./keychain-port.ts";
import { SecretValue } from "./secret-value.ts";

const ref = credentialRef("cred_00000000000000000000000001");
function fixture(status = 0, failAt = "") {
  const owned = new Set<number>();
  const calls: string[] = [];
  let sequence = 10;
  const allocate = (name: string) => {
    if (name === failAt) throw new Error("synthetic-native-error-never-returned");
    const id = ++sequence;
    owned.add(id);
    return id;
  };
  let copied: Uint8Array | undefined;
  const invoke = (name: string) => {
    calls.push(name);
    if (name === failAt) throw new Error("native_failure");
    return status;
  };
  const api: NativeApi = {
    constant: () => 1,
    string: () => allocate("string"),
    data: () => allocate("data"),
    dictionary: () => allocate("dictionary"),
    scope: () => [],
    add: () => invoke("add"),
    update: () => invoke("update"),
    delete: () => invoke("delete"),
    copy: () => ({ status: invoke("copy"), ref: allocate("output") }),
    bytes: () => {
      invoke("bytes");
      copied = new TextEncoder().encode("native-synthetic-value");
      return copied;
    },
    release(pointer: NativeRef) {
      expect(owned.delete(pointer)).toBe(true);
    },
    close: () => {
      calls.push("close");
    },
  };
  let loads = 0;
  const backend = new LazyNativeKeychain(() => {
    loads += 1;
    return api;
  });
  const port = new ScopedKeychain(backend, () => true);
  return { backend, port, owned, calls, loads: () => loads, copied: () => copied };
}

test("native loader is lazy and unauthorized access cannot load it", () => {
  const f = fixture();
  expect(f.loads()).toBe(0);
  const denied = new ScopedKeychain(f.backend, () => false);
  expect(denied.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })).toEqual({
    ok: false,
    reason: "not_permitted",
  });
  expect(f.loads()).toBe(0);
  const read = f.port.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" });
  expect(read.ok).toBe(true);
  if (read.ok) read.value.dispose();
  expect(f.copied()?.every((byte) => byte === 0)).toBe(true);
  expect(f.owned.size).toBe(0);
  f.backend.close();
  f.backend.close();
  expect(f.calls.filter((call) => call === "close")).toHaveLength(1);
  expect(f.port.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })).toEqual({
    ok: false,
    reason: "unavailable",
  });
});

test.each([
  [0, undefined],
  [-25300, "not_set"],
  [-25299, "conflict"],
  [-25308, "keychain_denied"],
  [-25293, "keychain_denied"],
  [-128, "keychain_denied"],
  [-50, "uncertain"],
] as const)("native status %s is typed and replacement never deletes", (status, reason) => {
  const f = fixture(status);
  const value = SecretValue.fromText("synthetic-native-input");
  const result = f.port.replace(ref, value);
  expect(result).toEqual(reason ? { ok: false, reason } : { ok: true, value: undefined });
  expect(f.calls).toEqual(["update"]);
  expect(f.owned.size).toBe(0);
  value.dispose();
  f.backend.close();
});

test.each(["string", "data", "dictionary", "add"])("native write failure at %s releases allocations", (failAt) => {
  const f = fixture(0, failAt);
  const value = SecretValue.fromText("synthetic-native-input");
  expect(f.port.create(ref, value)).toEqual({ ok: false, reason: failAt === "add" ? "uncertain" : "unavailable" });
  expect(f.owned.size).toBe(0);
  value.dispose();
  f.backend.close();
});

test.each(["copy", "bytes"])("read failure at %s releases query and output", (failAt) => {
  const f = fixture(0, failAt);
  expect(f.port.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })).toEqual({
    ok: false,
    reason: "unavailable",
  });
  expect(f.owned.size).toBe(0);
  f.backend.close();
});

test("read error with an output reference releases it; remove submits once", () => {
  const f = fixture(-25308);
  expect(f.port.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })).toEqual({
    ok: false,
    reason: "keychain_denied",
  });
  expect(f.owned.size).toBe(0);
  expect(f.port.remove(ref)).toEqual({ ok: false, reason: "keychain_denied" });
  expect(f.calls).toEqual(["copy", "delete"]);
  expect(f.owned.size).toBe(0);
  f.backend.close();
});

test("review 5: native reconcile never obtains decrypted bytes", () => {
  const f = fixture();
  expect(f.port.reconcile(ref)).toEqual({ ok: true, value: "present" });
  expect(f.calls).toEqual(["copy"]);
  expect(f.copied()).toBeUndefined();
  expect(f.owned.size).toBe(0);
  f.backend.close();
  const missing = fixture(-25300);
  expect(missing.port.reconcile(ref)).toEqual({ ok: true, value: "absent" });
  missing.backend.close();
});
