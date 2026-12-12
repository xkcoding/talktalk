import { expect, test } from "bun:test";

import { FRAME_LIMITS, type CoreFrame } from "@talktalk/protocol";

import { Authenticator } from "./auth.ts";
import type { HelperRegistration } from "./helper-registry.ts";
import { Ingress } from "./ingress.ts";
import { SnapshotStream } from "./snapshot.ts";
import { Subscriptions } from "./subscriptions.ts";
import { harness } from "./testing/harness.ts";
import { transportStore } from "./testing/store.ts";
import { newToken, tokenVerifier } from "./token.ts";

test("INV-TRANSPORT-002 reconnect replaces offline deletes across 15 synthetic lane tasks", async () => {
  const h = transportStore();
  const ids = Array.from({ length: 15 }, () => h.ports.ids.id("task"));
  for (const id of ids) await h.commit(h.insert(id));
  const base = { store: h.store, projection: h.projected, safe: () => true };
  const old = new Subscriptions(base, h.sink);
  const sub = h.ports.ids.id("sub");
  old.subscribe(sub, ["tasks"]);
  expect(h.client.rows.size).toBe(15);
  old.close();
  h.client.reset();
  for (const [i, id] of ids.entries())
    await h.commit({
      changes: [
        i % 2 === 0
          ? { op: "delete", entity: "task", id, expectedVersion: 1, decider: "rule:fixture" }
          : {
              op: "update",
              entity: "task",
              id,
              expectedVersion: 1,
              fields: { title: "offline" },
              decider: "rule:fixture",
            },
      ],
    });
  const count = h.received.length;
  old.drain();
  old.subscribe(sub, ["tasks"]);
  expect(h.received).toHaveLength(count);
  const fresh = new Subscriptions(base, h.sink);
  fresh.subscribe(sub, ["tasks"]);
  expect([...h.client.rows.values()]).toEqual([...h.expected()]);
  expect(h.client.rows.size).toBe(7);
  fresh.close();
  h.store.close();
});

test("partial multi-chunk snapshots are never installed; a reset fences the old generation", async () => {
  const h = transportStore();
  await h.commit(h.insert());
  const snapshot = h.store.snapshot(["tasks"]);
  const row = snapshot.rows[0];
  if (!row) throw new Error("fixture missing");
  const rows = Array.from({ length: 160 }, () => ({
    ...row,
    id: h.ports.ids.id("task"),
    fields: { ...row.fields, coverageGaps: Array.from({ length: 64 }, () => "x".repeat(200)) },
  }));
  let partial = true,
    offered = 0;
  const source = {
    subscribe: h.store.subscribe.bind(h.store),
    snapshot: () => ({ ...snapshot, rows: partial ? rows : [row] }),
  };
  const manager = new Subscriptions(
    { store: source, projection: h.projected, safe: () => true },
    {
      ...h.sink,
      offer(frame) {
        offered += 1;
        if (partial && offered > 1) return false;
        return h.sink.offer(frame);
      },
    },
  );
  const sub = h.ports.ids.id("sub");
  manager.subscribe(sub, ["tasks"]);
  expect(h.received[0]).toMatchObject({ type: "snapshot", chunk: { index: 0, last: false } });
  expect(h.client.ready).toBe(false);
  expect(h.client.rows.size).toBe(0);
  partial = false;
  h.client.reset();
  manager.subscribe(sub, ["tasks"]);
  manager.drain();
  expect(h.client.ready).toBe(true);
  expect(h.client.rows.size).toBe(1);
  for (const frame of h.received)
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThanOrEqual(FRAME_LIMITS.owner);
  manager.close();
  h.store.close();
});

test.each(["frames", "bytes"])(
  "slow consumers exceeding queue %s disconnect while a healthy stream continues",
  async (bound) => {
    const h = transportStore();
    await h.commit(h.insert());
    const snapshot = h.store.snapshot(["tasks"]);
    const row = snapshot.rows[0];
    if (!row) throw new Error("fixture missing");
    const listeners = new Set<Parameters<typeof h.store.subscribe>[1]>();
    const source = {
      snapshot: () => snapshot,
      subscribe: (_topics: readonly string[], listener: Parameters<typeof h.store.subscribe>[1]) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const failures: CoreFrame[] = [];
    let healthy = 0;
    const options = { store: source, projection: h.projected, topics: ["tasks"], safe: () => true };
    const slow = new SnapshotStream({
      ...options,
      subscriptionId: h.ports.ids.id("sub"),
      sink: {
        offer: () => false,
        fail: (f) => {
          failures.push(f);
        },
      },
    });
    const fast = new SnapshotStream({
      ...options,
      subscriptionId: h.ports.ids.id("sub"),
      sink: {
        offer: () => {
          healthy += 1;
          return true;
        },
        fail: () => {
          throw new Error("healthy stream failed");
        },
      },
    });
    slow.start();
    fast.start();
    const count = bound === "frames" ? 1025 : 700;
    for (let i = 1; i <= count; i += 1) {
      const next = {
        ...row,
        version: i + 1,
        fields: {
          ...row.fields,
          ...(bound === "bytes" ? { coverageGaps: Array.from({ length: 64 }, () => "x".repeat(200)) } : {}),
        },
      };
      for (const listener of listeners)
        listener({ kind: "row", seq: snapshot.seq + i, topic: "tasks", op: "update", row: next });
    }
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ fatal: true, error: { details: { resnapshotRequired: true } } });
    expect(healthy).toBe(count + 1);
    slow.drain();
    expect(listeners.size).toBe(1);
    slow.close();
    fast.close();
    h.store.close();
  },
);

test("15 simultaneous helper identities remain peer-bound across reconnect and revocation", async () => {
  const h = harness("helper");
  const registrations = new Map<string, HelperRegistration>();
  const tokens: string[] = [];
  const rows: HelperRegistration[] = [];
  for (let i = 0; i < 15; i += 1) {
    const token = newToken(h.ports.random);
    tokens.push(token);
    const row = {
      ...h.registration,
      laneId: h.ports.ids.id("lane"),
      taskId: h.ports.ids.id("task"),
      attemptId: h.ports.ids.id("attempt"),
      hostPid: 100 + i,
      verifier: tokenVerifier("helper", token),
    };
    rows.push(row);
    registrations.set(row.laneId, row);
  }
  const auth = new Authenticator(
    501,
    "ab".repeat(32),
    { read: (id) => Promise.resolve(registrations.get(id)), watch: () => () => {} },
    h.ports,
  );
  const fixtures = rows.map((row, i) => {
    const sent: CoreFrame[] = [],
      frames: string[] = [];
    let delivered = 0;
    const options = {
      ...h.options,
      auth,
      peer: { uid: 501, pid: row.hostPid, sandbox: "clear" as const },
      hooks: {
        ...h.hooks,
        send: (f: Parameters<typeof h.hooks.send>[0]) => {
          frames.push(f.type);
          if (f.type === "error") sent.push(f);
        },
        lane: () => {
          delivered += 1;
          return Promise.resolve(undefined);
        },
      },
    };
    const hello = { ...h.laneHello, laneId: row.laneId, hostPid: row.hostPid, laneToken: tokens[i] };
    return { options, hello, sent, frames, delivered: () => delivered };
  });
  const first = fixtures.map((f) => new Ingress(f.options));
  await Promise.all(first.map((c, i) => c.receive(Buffer.from(`${JSON.stringify(fixtures[i]?.hello)}\n`))));
  expect(first.every((c) => !c.closed)).toBe(true);
  for (const c of first) c.close();
  const second = fixtures.map((f) => new Ingress(f.options));
  await Promise.all(second.map((c, i) => c.receive(Buffer.from(`${JSON.stringify(fixtures[i]?.hello)}\n`))));
  for (const [i, f] of fixtures.entries()) {
    expect(f.frames).toEqual(["lane.welcome", "lane.welcome"]);
    const foreign = rows[(i + 1) % rows.length];
    if (!foreign) throw new Error("fixture missing");
    const bad = new Ingress(f.options);
    await bad.receive(
      Buffer.from(
        `${JSON.stringify({ ...f.hello, laneId: foreign.laneId, laneToken: tokens[(i + 1) % rows.length] })}\n`,
      ),
    );
    expect(f.sent.at(-1)).toMatchObject({ type: "error", error: { code: "unauthorized" } });
  }
  const revoked = rows[0];
  if (!revoked) throw new Error("fixture missing");
  registrations.delete(revoked.laneId);
  await Promise.all(second.map((c) => c.receive(Buffer.from('{"type":"pong","nonce":1}\n'))));
  expect(second.map((c) => c.closed)).toEqual([true, ...Array.from({ length: 14 }, () => false)]);
  expect(fixtures.map((f) => f.delivered())).toEqual([0, ...Array.from({ length: 14 }, () => 1)]);
  for (const c of second) c.close();
  h.connection.close();
});

test("17th subscription is a permanent scoped limit and leaves the first 16 live", async () => {
  const h = transportStore();
  await h.commit(h.insert());
  const manager = new Subscriptions(
    { store: h.store, projection: h.projected, safe: () => true },
    {
      offer: (frame) => {
        h.received.push(frame);
        return true;
      },
      fail: (frame) => {
        h.received.push(frame);
      },
    },
  );
  for (let i = 0; i < 17; i += 1) manager.subscribe(h.ports.ids.id("sub"), ["tasks"]);
  expect(h.received.at(-1)).toMatchObject({
    type: "error",
    fatal: false,
    error: { code: "invalid_args", retryable: false, message: "subscription_limit" },
  });
  expect(h.received.at(-1)).not.toHaveProperty("error.details.resnapshotRequired");
  const before = h.received.length;
  await h.commit(h.insert());
  expect(h.received.length - before).toBe(16);
  manager.close();
  h.store.close();
});

test("an oversized snapshot row produces a non-retryable frame limit", async () => {
  const h = transportStore();
  await h.commit(h.insert());
  const stream = h.stream({
    ...h.projected,
    rows: (snapshot) =>
      h.projected.rows(snapshot).map((row) => Object.assign({}, row, { title: "x".repeat(FRAME_LIMITS.owner + 1) })),
  });
  stream.start();
  expect(h.received.at(-1)).toMatchObject({
    type: "error",
    fatal: false,
    error: { code: "frame_too_large", retryable: false },
  });
  expect(h.received.at(-1)).not.toHaveProperty("error.details.resnapshotRequired");
  stream.close();
  h.store.close();
});
