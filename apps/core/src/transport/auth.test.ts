import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { fakePorts } from "../kernel/fakes.ts";
import { commitWrites, createTask, fakeStore, fixtureRegistry } from "../store/testing/fixture.ts";
import { Authenticator } from "./auth.ts";
import { HelperRegistry, registerTransport, type HelperRegistration, type Helpers } from "./helper-registry.ts";
import { OwnerTokenFile } from "./owner-token.ts";
import { inspectPeer, type Peer, type PeerAPI } from "./peer.ts";
import { matchesToken, newToken, tokenVerifier } from "./token.ts";

const ownerToken = "ab".repeat(32);
const helperToken = "cd".repeat(32);
const peer: Peer = { uid: 501, pid: 80, sandbox: "clear" };

function setup() {
  const ports = fakePorts();
  const registration: HelperRegistration = {
    laneId: "lane_test",
    taskId: "task_test",
    attemptId: "attempt_test",
    generation: 1,
    uid: 501,
    hostPid: 80,
    expiresAt: ports.clock.wallMs() + 1000,
    verifier: tokenVerifier("helper", helperToken),
  };
  const rows = new Map([[registration.laneId, registration]]);
  const watches = new Set<() => void>();
  const helpers: Helpers = {
    read: (id) => Promise.resolve(rows.get(id)),
    watch: (fn) => {
      watches.add(fn);
      return () => {
        watches.delete(fn);
      };
    },
  };
  const auth = new Authenticator(501, ownerToken, helpers, ports);
  let disconnected = 0;
  const input = {
    endpoint: "helper" as const,
    peer,
    token: helperToken,
    laneId: registration.laneId,
    hostPid: peer.pid,
    disconnect: () => {
      disconnected += 1;
    },
  };
  return { ports, registration, rows, helpers, auth, input, disconnected: () => disconnected };
}

test.each([
  ["missing peer", undefined, ownerToken],
  ["foreign uid", { ...peer, uid: 502 }, ownerToken],
  ["missing pid", { ...peer, pid: 0 }, ownerToken],
  ["sandboxed", { ...peer, sandbox: "sandboxed" }, ownerToken],
  ["unknown sandbox", { ...peer, sandbox: "unknown" }, ownerToken],
  ["missing token", peer, undefined],
  ["wrong token", peer, "ef".repeat(32)],
  ["helper on owner", peer, helperToken],
  ["bad token shape", peer, "short"],
] as const)("INV-TRANSPORT-001 rejects %s without granting a principal", async (_name, candidate, token) => {
  const f = setup();
  expect(await f.auth.authenticate({ ...f.input, endpoint: "owner", peer: candidate, token })).toBeUndefined();
});

test.each(["owner token", "other lane", "forged host", "expired", "revoked", "foreign registration"])(
  "rejects helper %s",
  async (variant) => {
    const f = setup();
    const input = { ...f.input };
    if (variant === "owner token") input.token = ownerToken;
    if (variant === "other lane") input.laneId = "lane_other";
    if (variant === "forged host") input.hostPid += 1;
    if (variant === "expired") f.ports.time.advance(1000);
    if (variant === "revoked") f.rows.clear();
    if (variant === "foreign registration") f.rows.set(input.laneId, { ...f.registration, uid: 502 });
    expect(await f.auth.authenticate(input)).toBeUndefined();
  },
);

test("rotation invalidates owners and expiry closes helper sessions with no ingress", async () => {
  const f = setup();
  const owner = await f.auth.authenticate({ ...f.input, endpoint: "owner", token: ownerToken });
  const helper = await f.auth.authenticate(f.input);
  expect(owner?.principal.kind).toBe("owner");
  expect(helper?.principal.kind).toBe("helper");
  f.auth.rotateOwner("ef".repeat(32));
  expect(await owner?.valid()).toBe(false);
  expect(await helper?.valid()).toBe(true);
  expect(f.disconnected()).toBe(1);
  f.ports.time.advance(1000);
  expect(f.disconnected()).toBe(2);
  expect(await helper?.valid()).toBe(false);
});

test("expired owner and unavailable registration inspection fail closed", async () => {
  const f = setup();
  f.auth.rotateOwner(ownerToken, f.ports.clock.wallMs());
  expect(await f.auth.authenticate({ ...f.input, endpoint: "owner", token: ownerToken })).toBeUndefined();
  f.helpers.read = () => Promise.reject(new Error("synthetic private detail"));
  expect(await f.auth.authenticate(f.input)).toBeUndefined();
});

test("replacement/revocation fences active helpers without revoking another lane", async () => {
  const f = setup();
  f.rows.set("lane_other", { ...f.registration, laneId: "lane_other" });
  const first = await f.auth.authenticate(f.input);
  const other = await f.auth.authenticate({ ...f.input, laneId: "lane_other" });
  f.rows.set(f.registration.laneId, { ...f.registration, generation: 2 });
  expect(await first?.valid()).toBe(false);
  expect(await other?.valid()).toBe(true);
  f.rows.delete("lane_other");
  expect(await other?.valid()).toBe(false);
  expect(f.disconnected()).toBe(2);
});

test.each(["uid", "pid", "sandbox", "pid changed", "throws"])("native adapter fails closed for %s", (failure) => {
  let pidCalls = 0;
  const api: PeerAPI = {
    uid: () => (failure === "uid" ? undefined : 501),
    pid: () => {
      pidCalls += 1;
      return failure === "pid" ? undefined : failure === "pid changed" && pidCalls > 1 ? 81 : 80;
    },
    sandbox: () => {
      if (failure === "throws") throw new Error("native");
      return -1;
    },
  };
  expect(inspectPeer(api, 10)?.sandbox ?? "unknown").toBe("unknown");
});

test.each([0, 1])("native classification preserves clear versus sandboxed (%i)", (status) => {
  expect(inspectPeer({ uid: () => 501, pid: () => 80, sandbox: () => status }, 10)).toEqual({
    ...peer,
    sandbox: status === 0 ? "clear" : "sandboxed",
  });
});

test("verifiers are audience-bound; secure-source byte width is enforced", () => {
  const ports = fakePorts();
  const token = newToken(ports.random);
  expect(token).toHaveLength(64);
  expect(matchesToken("owner", token, tokenVerifier("helper", token))).toBe(false);
  expect(matchesToken("owner", token, tokenVerifier("owner", token))).toBe(true);
  expect(() => newToken({ next: () => 0, bytes: () => new Uint8Array(1) })).toThrow("token_source_failed");
});

test("private helper verifiers survive restart and terminal transitions revoke only the matching task", async () => {
  const fixture = fixtureRegistry();
  registerTransport(fixture.registry);
  const f = fakeStore(1, { fixture });
  const helpers = new HelperRegistry(f.store);
  const sample = setup().registration;
  await commitWrites(f.store, createTask(sample.taskId));
  await helpers.put(sample);
  await helpers.put({ ...sample, laneId: "lane_other", taskId: "task_other" });
  expect(f.store.snapshot(["tasks", "transport.helper"]).records).toEqual([]);
  f.store.close();
  const restarted = fakeStore(2, { path: f.path, fixture });
  const h = new HelperRegistry(restarted.store);
  expect(await h.read(sample.laneId)).toEqual(sample);
  const outcome = await commitWrites(restarted.store, {
    changes: [
      { op: "update", entity: "task", id: sample.taskId, expectedVersion: 1, state: "cancelled", decider: "owner" },
    ],
  });
  expect(outcome.ok).toBe(true);
  expect(await h.read(sample.laneId)).toBeUndefined();
  expect(await h.read("lane_other")).toBeDefined();
  await h.revoke("lane_other");
  expect(await h.read("lane_other")).toBeUndefined();
  restarted.store.close();
});

test("owner control file is 0600, stable across restart, rotates explicitly and refuses symlinks/modes", () => {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "owner-"));
  chmodSync(root, 0o700);
  const run = path.join(root, "run");
  mkdirSync(run, { mode: 0o700 });
  const file = path.join(run, "owner.token");
  const ports = fakePorts();
  const uid = statSync(root).uid;
  const tokens = new OwnerTokenFile(run, uid, ports.random);
  const first = tokens.load();
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(new OwnerTokenFile(run, uid, ports.random).load()).toBe(first);
  expect(tokens.rotate()).not.toBe(first);
  chmodSync(file, 0o644);
  expect(() => tokens.load()).toThrow("unsafe_token_path");
  const alias = path.join(root, "alias");
  symlinkSync(run, alias);
  expect(() => new OwnerTokenFile(alias, uid, ports.random).load()).toThrow();
});

test("read_only store preserves authenticated helpers without writer transactions", async () => {
  const fixture = fixtureRegistry();
  registerTransport(fixture.registry);
  let fault = false,
    begins = 0;
  const f = fakeStore(1, {
    fixture,
    hooks: {
      beforeBegin: () => {
        begins += 1;
      },
      beforeCommit: () => {
        if (fault) throw Object.assign(new Error("fixture disk full"), { code: "SQLITE_FULL" });
      },
    },
  });
  const helpers = new HelperRegistry(f.store);
  const row = setup().registration;
  await helpers.put(row);
  const auth = new Authenticator(501, ownerToken, helpers, f.ports);
  const input = {
    endpoint: "helper" as const,
    peer,
    token: helperToken,
    laneId: row.laneId,
    hostPid: 80,
    disconnect: () => {},
  };
  const first = await auth.authenticate(input);
  expect(first).toBeDefined();
  fault = true;
  await commitWrites(f.store, createTask("failure"));
  expect(f.store.health).toBe("read_only");
  const before = begins;
  let second;
  try {
    expect(await first?.valid()).toBe(true);
    second = await auth.authenticate(input);
    expect(second).toBeDefined();
    expect(begins).toBe(before);
    expect(f.store.snapshot(["tasks"]).records).toEqual([]);
  } finally {
    first?.close();
    second?.close();
    f.store.close();
  }
});

test("committed helper revocation closes only its live real-registry session", async () => {
  const fixture = fixtureRegistry();
  registerTransport(fixture.registry);
  const f = fakeStore(1, { fixture });
  const helpers = new HelperRegistry(f.store);
  const row = setup().registration;
  await helpers.put(row);
  await helpers.put({ ...row, laneId: "other" });
  const closed = Promise.withResolvers<void>();
  const auth = new Authenticator(501, ownerToken, helpers, f.ports);
  const input = {
    endpoint: "helper" as const,
    peer,
    token: helperToken,
    laneId: row.laneId,
    hostPid: 80,
    disconnect: () => closed.resolve(),
  };
  const first = await auth.authenticate(input);
  const other = await auth.authenticate({
    ...input,
    laneId: "other",
    disconnect: () => {
      throw new Error("other lane closed");
    },
  });
  try {
    await helpers.revoke(row.laneId);
    await closed.promise;
    expect(await first?.valid()).toBe(false);
    expect(await other?.valid()).toBe(true);
  } finally {
    first?.close();
    other?.close();
    f.store.close();
  }
});
