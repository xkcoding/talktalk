import { expect, test } from "bun:test";

import { entitlementFixture } from "./entitlement-fixture.ts";
import { prepareLaneSecrets, type InjectionNotice, type TrustedSecretHost } from "./injection.ts";
import { Redactor } from "./redaction.ts";

function fixture() {
  const base = entitlementFixture();
  const core = new Redactor();
  const hostRedactor = new Redactor();
  const notices: InjectionNotice[] = [];
  const events: string[] = [];
  let active = true;
  const emitted: string[] = [];
  let receivedEnvironment: Readonly<Record<string, string>> | undefined;
  const ports = {
    keychain: base.keychain,
    fence: () => (active ? base.entitlement : { ...base.entitlement, state: "revoked" as const }),
    redactor: core,
    notify: (notice: InjectionNotice) => {
      notices.push(notice);
    },
  };
  const host: TrustedSecretHost = {
    register(secrets) {
      events.push("register");
      const releases: (() => void)[] = [];
      secrets.visit((_binding, value) => {
        value.use((bytes) => expect(core.text(new TextDecoder().decode(bytes))).toBe("[redacted]"));
        releases.push(hostRedactor.register(value));
      });
      return {
        identity: secrets.request,
        closeStreams: () => {
          releases.forEach((release) => release());
          events.push("closed");
        },
      };
    },
    start(_request, env, fence) {
      events.push("fence");
      if (!fence()) return "refused";
      events.push("spawn");
      receivedEnvironment = env;
      expect(Object.keys(env)).toEqual(["PROVIDER_0_KEY", "PROVIDER_1_KEY"]);
      for (const value of Object.values(env)) emitted.push(hostRedactor.text(value));
      return "started";
    },
  };
  return {
    ...base,
    core,
    hostRedactor,
    notices,
    events,
    emitted,
    ports,
    host,
    revoke: () => {
      active = false;
    },
    env: () => receivedEnvironment,
  };
}

test("INV-CRED-004 handoff is one-use, memory-only and installs both redactors before spawn", () => {
  const f = fixture();
  const prepared = prepareLaneSecrets(f.request, f.ports);
  expect(prepared.ok).toBe(true);
  if (!prepared.ok) return;
  expect(() => JSON.stringify(prepared.value)).toThrow("handoff_serialization_forbidden");
  const started = prepared.value.consume(f.host);
  expect(started.ok && started.value.status).toBe("started");
  expect(f.events).toEqual(["register", "fence", "spawn"]);
  expect(f.emitted).toEqual(["[redacted]", "[redacted]"]);
  expect(Object.keys(f.env() ?? {})).toEqual([]);
  expect(prepared.value.consume(f.host).ok).toBe(false);
  if (started.ok) started.value.protection.closeStreams();
  f.backend.dispose();
});

test.each(["before-transfer", "before-spawn"])("revocation at %s prevents startup", (when) => {
  const f = fixture();
  const prepared = prepareLaneSecrets(f.request, f.ports);
  if (!prepared.ok) throw new Error("prepare_failed");
  if (when === "before-transfer") f.revoke();
  const host = {
    ...f.host,
    start: (...args: Parameters<TrustedSecretHost["start"]>) => {
      f.revoke();
      return f.host.start(...args);
    },
  };
  const result = prepared.value.consume(host);
  expect(result.ok && result.value.status).toBe("refused");
  expect(f.events.includes("spawn")).toBe(false);
  if (when === "before-transfer") expect(f.events.includes("register")).toBe(false);
  expect(f.notices).toHaveLength(0);
  f.backend.dispose();
});

test("revocation after spawn reports exposure once and retains masks until streams close", () => {
  const f = fixture();
  const prepared = prepareLaneSecrets(f.request, f.ports);
  if (!prepared.ok) throw new Error("prepare_failed");
  const result = prepared.value.consume(f.host);
  if (!result.ok) throw new Error("consume_failed");
  prepared.value.cancel();
  expect(f.hostRedactor.text("opaque-synthetic-credential-0")).toBe("[redacted]");
  f.revoke();
  expect(result.value.protection.revalidate()).toBe(false);
  expect(result.value.protection.revalidate()).toBe(false);
  expect(f.notices).toHaveLength(1);
  expect(JSON.stringify(f.notices).includes("opaque-synthetic")).toBe(false);
  expect(f.hostRedactor.text("opaque-synthetic-credential-0")).toBe("[redacted]");
  expect(prepareLaneSecrets(f.request, f.ports).ok).toBe(false);
  result.value.protection.closeStreams();
  expect(f.hostRedactor.text("opaque-synthetic-credential-0")).toBe("opaque-synthetic-credential-0");
  f.backend.dispose();
});

test.each(["registration", "start", "missing-fence", "wrong-ack"])(
  "host failure %s never replays a handoff",
  (stage) => {
    const f = fixture();
    const prepared = prepareLaneSecrets(f.request, f.ports);
    if (!prepared.ok) throw new Error("prepare_failed");
    const host: TrustedSecretHost = {
      register: (secrets) => {
        if (stage === "registration") throw new Error("raw-host-failure");
        const registration = f.host.register(secrets);
        return stage === "wrong-ack"
          ? { ...registration, identity: { ...registration.identity, generation: 2 } }
          : registration;
      },
      start: (_request, _environment, fence) => {
        if (stage === "missing-fence") return "started";
        fence();
        throw new Error("lost_after_possible_spawn");
      },
    };
    const result = prepared.value.consume(host);
    expect(result.ok && result.value.status).toBe(
      stage === "registration" || stage === "wrong-ack" ? "refused" : "unknown",
    );
    expect(prepared.value.consume(host).ok).toBe(false);
    if (result.ok) {
      if (result.value.status === "unknown") expect(f.core.text("opaque-synthetic-credential-0")).toBe("[redacted]");
      result.value.protection.closeStreams();
    }
    f.backend.dispose();
  },
);

test("partial resolution, verification and cancellation cannot reach a host", () => {
  const f = fixture();
  expect(prepareLaneSecrets({ ...f.request, purpose: "verification" }, f.ports).ok).toBe(false);
  expect(f.backend.calls).toHaveLength(0);
  f.backend.failNext("not_set");
  expect(prepareLaneSecrets(f.request, f.ports).ok).toBe(false);
  const prepared = prepareLaneSecrets(f.request, f.ports);
  if (!prepared.ok) throw new Error("prepare_failed");
  prepared.value.cancel();
  expect(prepared.value.consume(f.host).ok).toBe(false);
  expect(f.events).toEqual([]);
  f.backend.dispose();
});

test("host cleanup exceptions stay opaque and preserve redaction until closure succeeds", () => {
  const f = fixture();
  const prepared = prepareLaneSecrets(f.request, f.ports);
  if (!prepared.ok) throw new Error("prepare_failed");
  let failCleanup = true;
  const host: TrustedSecretHost = {
    ...f.host,
    register: (secrets) => {
      const registration = f.host.register(secrets);
      return {
        ...registration,
        closeStreams: () => {
          if (failCleanup) throw new Error("synthetic-sensitive-host-diagnostic");
          registration.closeStreams();
        },
      };
    },
    start: () => "refused",
  };
  let outcome: ReturnType<typeof prepared.value.consume> | undefined;
  expect(() => {
    outcome = prepared.value.consume(host);
  }).not.toThrow();
  expect(f.core.text("opaque-synthetic-credential-0")).toBe("[redacted]");
  failCleanup = false;
  if (outcome?.ok) outcome.value.protection.closeStreams();
  expect(f.core.text("opaque-synthetic-credential-0")).toBe("opaque-synthetic-credential-0");
  f.backend.dispose();
});

test("review 4: refused after a granted fence retains core and host masks", () => {
  const f = fixture();
  const prepared = prepareLaneSecrets(f.request, f.ports);
  if (!prepared.ok) throw new Error("prepare_failed");
  const outcome = prepared.value.consume({
    ...f.host,
    start: (_request, _env, fence) => {
      expect(fence()).toBe(true);
      return "refused";
    },
  });
  expect(outcome.ok && outcome.value.status).toBe("unknown");
  expect(f.core.text("opaque-synthetic-credential-0")).toBe("[redacted]");
  expect(f.hostRedactor.text("opaque-synthetic-credential-0")).toBe("[redacted]");
  expect(f.events.includes("closed")).toBe(false);
  expect(prepared.value.consume(f.host).ok).toBe(false);
  if (outcome.ok) outcome.value.protection.closeStreams();
  f.backend.dispose();
});
