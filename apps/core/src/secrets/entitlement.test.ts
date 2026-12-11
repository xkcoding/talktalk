import { expect, test } from "bun:test";

import { entitlementFixture } from "./entitlement-fixture.ts";
import { resolveLaneSecrets, safeEnvName, type Entitlement } from "./entitlement.ts";
import type { SecretValue } from "./secret-value.ts";

test("only exact owner-confirmed refs resolve, with no unrelated credential", () => {
  const f = entitlementFixture();
  const result = resolveLaneSecrets(f.request, f.keychain, () => f.entitlement);
  expect(result.ok).toBe(true);
  expect(f.backend.calls.map((call) => call.ref)).toEqual(f.request.bindings.map((binding) => binding.ref));
  if (result.ok) {
    expect(() => JSON.stringify(result.value)).toThrow("resolution_serialization_forbidden");
    result.value.dispose();
    expect(() => result.value.visit(() => {})).toThrow("resolution_disposed");
  }
  f.backend.dispose();
});

test.each([
  { state: "revoked" },
  { state: "unknown" },
  { source: "agent_grant" },
  { templateVersion: 2 },
  { mandateVersion: 2 },
  { generation: 2 },
  { destinations: [] },
  { bindings: [] },
  { taskId: "task_00000000000000000000000002" },
  { attemptId: "attempt_00000000000000000000000002" },
] satisfies Partial<Entitlement>[])("entitlement scope mismatch rejects before any read", (patch) => {
  const f = entitlementFixture();
  expect(resolveLaneSecrets(f.request, f.keychain, () => ({ ...f.entitlement, ...patch })).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
});

test.each([
  "HOME",
  "CODEX_HOME",
  "PATH",
  "TT_SECRET",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
  "NODE_OPTIONS",
  "BUN_OPTIONS",
  "PYTHONPATH",
  "BASH_ENV",
  "XDG_CONFIG_HOME",
  "GIT_CONFIG",
  "SSH_AUTH_SOCK",
  "lowercase",
  "A=B",
])("reserved or malformed environment name %s is rejected", (name) => {
  const f = entitlementFixture();
  expect(safeEnvName(name)).toBe(false);
  const bindings = f.request.bindings.map((binding) => ({ ...binding, envName: name }));
  expect(resolveLaneSecrets({ ...f.request, bindings }, f.keychain, () => ({ ...f.entitlement, bindings })).ok).toBe(
    false,
  );
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
});

test("duplicate names and verification purpose reject even a matching entitlement", () => {
  const f = entitlementFixture();
  const bindings = f.request.bindings.map((binding) => ({ ...binding, envName: "SAME_KEY" }));
  expect(resolveLaneSecrets({ ...f.request, bindings }, f.keychain, () => ({ ...f.entitlement, bindings })).ok).toBe(
    false,
  );
  expect(resolveLaneSecrets({ ...f.request, purpose: "verification" }, f.keychain, () => f.entitlement).ok).toBe(false);
  expect(resolveLaneSecrets(f.request, f.keychain, () => undefined).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
});

test.each(["missing", "revoked", "exception"])("partial resolution is discarded on %s", (mode) => {
  const f = entitlementFixture();
  let reads = 0;
  let captured: SecretValue | undefined;
  let revoked = false;
  const keychain = {
    read: (ref: Parameters<typeof f.keychain.read>[0]) => {
      reads += 1;
      if (reads === 2 && mode === "exception") throw new Error("raw-native-error");
      if (reads === 2 && mode === "missing") f.backend.failNext("not_set");
      const result = f.keychain.read(ref, { kind: "lane", request: f.request });
      if (reads === 1 && result.ok) {
        captured = result.value;
        if (mode === "revoked") revoked = true;
      }
      return result;
    },
    create: f.keychain.create.bind(f.keychain),
    replace: f.keychain.replace.bind(f.keychain),
    remove: f.keychain.remove.bind(f.keychain),
    reconcile: f.keychain.reconcile.bind(f.keychain),
  };
  const result = resolveLaneSecrets(f.request, keychain, () =>
    revoked ? { ...f.entitlement, state: "revoked" } : f.entitlement,
  );
  expect(result.ok).toBe(false);
  expect(() => captured?.use(() => {})).toThrow("secret_disposed");
  expect(reads).toBe(mode === "revoked" ? 1 : 2);
  f.backend.dispose();
});

test.each(["templateId", "mandateId", "envName"] as const)("review 8: different %s never reaches storage", (field) => {
  const f = entitlementFixture();
  const changed =
    field === "envName"
      ? {
          ...f.entitlement,
          bindings: f.entitlement.bindings.map((binding) => ({ ...binding, envName: `OTHER_${binding.envName}` })),
        }
      : field === "templateId"
        ? { ...f.entitlement, templateId: "template_00000000000000000000000002" as const }
        : { ...f.entitlement, mandateId: "mandate_00000000000000000000000002" as const };
  expect(resolveLaneSecrets(f.request, f.keychain, () => changed).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  f.backend.dispose();
});
