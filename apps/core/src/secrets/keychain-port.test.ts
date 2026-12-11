import { expect, test } from "bun:test";
import { inspect } from "node:util";

import { entitlementFixture } from "./entitlement-fixture.ts";
import { entitled, resolveLaneSecrets } from "./entitlement.ts";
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
  expect(
    credentialStatus(keychain.create(ref, first, { kind: "owner", confirmationId: "synthetic-write-confirmation" }))
      .state,
  ).toBe("checking");
  expect(keychain.create(ref, first, { kind: "owner", confirmationId: "synthetic-write-confirmation" })).toEqual({
    ok: false,
    reason: "conflict",
  });
  expect(keychain.replace(ref, replacement, { kind: "owner", confirmationId: "synthetic-write-confirmation" }).ok).toBe(
    true,
  );
  const read = keychain.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" });
  expect(read.ok).toBe(true);
  if (read.ok) {
    expect(read.value.use((bytes) => new TextDecoder().decode(bytes) === "synthetic-replacement")).toBe(true);
    read.value.dispose();
  }
  expect(keychain.reconcile(ref)).toEqual({ ok: true, value: "present" });
  expect(keychain.remove(ref, { kind: "owner", confirmationId: "synthetic-write-confirmation" }).ok).toBe(true);
  expect(
    credentialStatus(keychain.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })).state,
  ).toBe("not_set");
  expect(keychain.replace(ref, replacement, { kind: "owner", confirmationId: "synthetic-write-confirmation" })).toEqual(
    { ok: false, reason: "not_set" },
  );
  first.dispose();
  replacement.dispose();
  backend.dispose();
});

test.each([false, true])("uncertain creation reconciles by reference (applied=%s)", (applied) => {
  const backend = new MemoryKeychain();
  const keychain = new ScopedKeychain(backend, () => true);
  const secret = value();
  backend.failNext("uncertain", applied);
  expect(keychain.create(ref, secret, { kind: "owner", confirmationId: "synthetic-write-confirmation" })).toEqual({
    ok: false,
    reason: "uncertain",
  });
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
  expect(keychain.create(ref, secret, { kind: "owner", confirmationId: "synthetic-write-confirmation" })).toEqual({
    ok: false,
    reason: "not_permitted",
  });
  allowed = true;
  expect(
    keychain.read(
      { ...ref, account: "cred_00000000000000000000000002" },
      { kind: "owner", confirmationId: "synthetic-owner-confirmation" },
    ).ok,
  ).toBe(false);
  expect(
    keychain.read(
      { ...ref, credentialId: "cred_invalid" },
      { kind: "owner", confirmationId: "synthetic-owner-confirmation" },
    ).ok,
  ).toBe(false);
  expect(backend.calls).toHaveLength(0);
  backend.failNext("keychain_denied");
  expect(
    credentialStatus(keychain.read(ref, { kind: "owner", confirmationId: "synthetic-owner-confirmation" })),
  ).toEqual({
    state: "keychain_denied",
    signal: "banner",
    validation: "unavailable",
  });
  secret.dispose();
  backend.dispose();
});

test("review 5: reads carry the current request to the storage authorization gate", () => {
  const f = entitlementFixture();
  let current = f.entitlement;
  const port = new ScopedKeychain(
    f.backend,
    (operation, stable, context) =>
      operation === "read" &&
      context?.kind === "lane" &&
      context.request.bindings.some((binding) => binding.ref.account === stable.account) &&
      entitled(context.request, current),
  );
  const read = resolveLaneSecrets(f.request, port, () => f.entitlement);
  expect(read.ok).toBe(true);
  if (read.ok) read.value.dispose();
  f.backend.calls.length = 0;
  current = { ...current, state: "revoked" };
  expect(resolveLaneSecrets(f.request, port, () => f.entitlement).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  current = { ...f.entitlement, templateVersion: 2 };
  expect(resolveLaneSecrets(f.request, port, () => f.entitlement).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
});

test("review 5: reconcile only checks metadata without reading a secret", () => {
  const backend = new MemoryKeychain();
  const port = new ScopedKeychain(backend, () => true);
  const secret = value();
  port.create(ref, secret, { kind: "owner", confirmationId: "synthetic-write-confirmation" });
  backend.calls.length = 0;
  expect(port.reconcile(ref)).toEqual({ ok: true, value: "present" });
  expect(backend.calls.map((call) => call.operation)).toEqual(["exists"]);
  secret.dispose();
  backend.dispose();
});

test.each(["create", "replace", "remove"] as const)(
  "round 2: %s requires current owner confirmation at the storage gate",
  (operation) => {
    const backend = new MemoryKeychain();
    const secret = value();
    if (operation !== "create") backend.create(ref, secret);
    backend.calls.length = 0;
    const context = { kind: "owner", confirmationId: "synthetic-write-confirmation" } as const;
    let current = true;
    const port = new ScopedKeychain(
      backend,
      (op, stable, access) =>
        current &&
        op === operation &&
        stable.account === ref.account &&
        access?.kind === "owner" &&
        access.confirmationId === context.confirmationId,
    );
    const write = () => (operation === "remove" ? port.remove(ref, context) : port[operation](ref, secret, context));
    expect(write().ok).toBe(true);
    backend.calls.length = 0;
    current = false;
    expect(write()).toEqual({ ok: false, reason: "not_permitted" });
    expect(backend.calls).toHaveLength(0);
    const permissive = new ScopedKeychain(backend, () => true);
    const args = operation === "remove" ? [ref] : [ref, secret];
    // Reflect exercises untyped callers without weakening the public context type.
    expect(Reflect.apply(permissive[operation], permissive, args)).toEqual({ ok: false, reason: "not_permitted" });
    expect(backend.calls).toHaveLength(0);
    secret.dispose();
    backend.dispose();
  },
);

test.each(["create", "replace", "remove"] as const)(
  "round 2: %s rejects missing owner context before authorization",
  (operation) => {
    const backend = new MemoryKeychain();
    const secret = value();
    backend.create(ref, secret);
    backend.calls.length = 0;
    let authorizations = 0;
    const port = new ScopedKeychain(backend, () => {
      authorizations += 1;
      return true;
    });
    const lane = entitlementFixture();
    lane.backend.dispose();
    for (const context of [undefined, { kind: "lane", request: lane.request }, { kind: "owner", confirmationId: "" }]) {
      const args = operation === "remove" ? [ref, context] : [ref, secret, context];
      expect(Reflect.apply(port[operation], port, args)).toEqual({ ok: false, reason: "not_permitted" });
    }
    expect(authorizations).toBe(0);
    expect(backend.calls).toHaveLength(0);
    secret.dispose();
    backend.dispose();
  },
);
