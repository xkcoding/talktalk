import assert from "node:assert/strict";
import { chmodSync, mkdirSync, statSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { isIdOf } from "@talktalk/protocol";

import type { HelperRegistration, HelperRegistry } from "../helper-registry.ts";
import { createServer } from "../internal-server.ts";
import { nativeListener } from "../listener-native.ts";
import { macPeerAPI } from "../peer-native.ts";
import { inspectPeer } from "../peer.ts";
import { serveEndpoint, type ServerOptions } from "../server.ts";
import { UnixClient } from "./client.ts";
import type { harness } from "./harness.ts";
import type { transportStore } from "./store.ts";

function sequence(frame: unknown): unknown {
  assert(frame && typeof frame === "object");
  return Reflect.get(frame, "seq");
}

function inetListeners(): string {
  const result = Bun.spawnSync({
    cmd: ["/usr/sbin/lsof", "-nP", "-a", "-p", String(process.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
    env: { ...process.env },
  });
  assert(result.exitCode === 0 || result.exitCode === 1);
  assert.equal(result.stderr.toString(), "");
  return result.stdout.toString();
}

export async function extraCheck(
  scenario: string,
  base: Omit<ServerOptions, "endpoint">,
  h: ReturnType<typeof transportStore>,
  wire: ReturnType<typeof harness>,
  registry: HelperRegistry,
  registration: HelperRegistration,
) {
  const clients: UnixClient[] = [];
  const api = scenario === "pressure" ? macPeerAPI() : undefined;
  let drains = 0;
  const endpoints: Awaited<ReturnType<typeof serveEndpoint>>[] = [];
  const connect = async (file: string, hello: unknown) => {
    const client = new UnixClient(file);
    clients.push(client);
    await client.ready;
    client.send(hello);
    await client.take(1);
    return client;
  };
  try {
    if (scenario === "stale") {
      const run = path.join(base.root, "run");
      mkdirSync(run, { mode: 0o700 });
      const file = path.join(run, "core.sock");
      const abandoned = nativeListener(
        file,
        (socket) => socket.destroy(),
        () => {},
      );
      chmodSync(file, 0o600);
      abandoned.close(); // Native descriptor listener leaves an actual stale socket inode.
      const inode = statSync(file).ino;
      await assert.rejects(serveEndpoint({ ...base, endpoint: "owner" }), { code: "endpoint_collision" });
      assert.equal(statSync(file).ino, inode);
      const endpoint = await serveEndpoint({
        ...base,
        endpoint: "owner",
        authority: { owns: () => true, stale: () => Promise.resolve(true) },
      });
      endpoints.push(endpoint);
      const client = await connect(endpoint.file, wire.ownerHello);
      assert.partialDeepStrictEqual(client.frames, [{ type: "welcome" }]);
      return;
    }
    const serve = api
      ? createServer((socket) => {
          socket.on("drain", () => {
            drains += 1;
          });
          const handle: unknown = Reflect.get(socket, "_handle");
          assert(handle && typeof handle === "object");
          const fd: unknown = Reflect.get(handle, "fd");
          assert(typeof fd === "number");
          return inspectPeer(api, fd);
        })
      : serveEndpoint;
    let snapshots = 0;
    const selected =
      scenario === "oversized"
        ? {
            ...base.projection,
            rows: (snapshot: Parameters<typeof base.projection.rows>[0]) => {
              snapshots += 1;
              const rows = base.projection.rows(snapshot);
              return snapshots === 2
                ? rows.map((row) => Object.assign({}, row, { title: "x".repeat(1024 * 1024) }))
                : rows;
            },
          }
        : base.projection;
    const owner = await serve({ ...base, projection: selected, endpoint: "owner" });
    endpoints.push(owner);
    if (scenario === "oversized") {
      const client = await connect(owner.file, wire.ownerHello);
      const subscribe = () =>
        client.send({ type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["tasks"] });
      subscribe();
      await client.take(2);
      subscribe();
      await client.take(3);
      assert.partialDeepStrictEqual(client.frames.at(-1), {
        type: "error",
        fatal: false,
        error: { code: "frame_too_large", retryable: false },
      });
      client.send({ type: "ping", nonce: 42 });
      subscribe();
      await client.take(5);
      assert.partialDeepStrictEqual(client.frames.slice(3), [{ type: "pong", nonce: 42 }, { type: "snapshot" }]);
      const row = h.store.snapshot(["tasks"]).rows[0];
      assert(row);
      await h.commit({
        changes: [
          {
            op: "update",
            entity: "task",
            id: row.id,
            expectedVersion: row.version,
            fields: { title: "still-live" },
            decider: "rule:fixture",
          },
        ],
      });
      await client.take(7);
      assert.partialDeepStrictEqual(client.frames.slice(5), [{ type: "changed" }, { type: "changed" }]);
      return;
    }
    if (scenario === "inet") {
      const helper = await serveEndpoint({ ...base, endpoint: "helper" });
      endpoints.push(helper);
      assert.equal(inetListeners(), "", "transport must not own any INET listener");
      // Negative control proves the inventory detects a real loopback TCP listener.
      const control = net.createServer();
      await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
      try {
        assert.match(inetListeners(), /127\.0\.0\.1:/);
      } finally {
        await new Promise<void>((resolve, reject) => control.close((error) => (error ? reject(error) : resolve())));
      }
      assert.equal(inetListeners(), "");
      return;
    }
    if (scenario === "tt-progress") {
      const entered = Promise.withResolvers<void>(),
        release = Promise.withResolvers<void>(),
        exited = Promise.withResolvers<void>();
      const observed: string[] = [];
      const helper = await serveEndpoint({
        ...base,
        endpoint: "helper",
        lane: async (_actor, frame) => {
          if (frame.type === "lane.tt") {
            entered.resolve();
            await release.promise;
            return { type: "lane.ttReply", callId: frame.callId, ok: true, value: { answer: "yes" } };
          }
          observed.push(frame.type);
          if (frame.type === "lane.exited") exited.resolve();
          return frame.type === "lane.journal" ? { type: "lane.ack", offset: frame.offset } : undefined;
        },
      });
      endpoints.push(helper);
      try {
        const client = await connect(helper.file, { ...wire.laneHello, hostPid: process.pid });
        client.send({
          type: "lane.tt",
          callId: h.ports.ids.id("call"),
          taskId: registration.taskId,
          attemptId: registration.attemptId,
          generation: registration.generation,
          op: "ask",
          args: { question: "continue?", timeoutMs: 86_400_000 },
        });
        await entered.promise;
        for (let offset = 0; offset < 3; offset += 1)
          client.send({ type: "lane.journal", offset, connEpoch: 1, at: h.ports.clock.now(), line: "{}" });
        client.send({ type: "lane.writeResult", outboxId: h.ports.ids.id("effect"), claimEpoch: 1, written: true });
        client.send({ type: "lane.exited", connEpoch: 1, code: 0, signal: null, at: h.ports.clock.now() });
        await exited.promise;
        await client.take(4);
        assert.deepEqual(observed, ["lane.journal", "lane.journal", "lane.journal", "lane.writeResult", "lane.exited"]);
        assert.partialDeepStrictEqual(
          client.frames.slice(1),
          [0, 1, 2].map((offset) => ({ type: "lane.ack", offset })),
        );
      } finally {
        release.resolve();
      }
      return;
    }
    if (scenario === "revocation") {
      const helper = await serveEndpoint({
        ...base,
        endpoint: "helper",
        lane: (_actor, frame) =>
          Promise.resolve(frame.type === "lane.journal" ? { type: "lane.ack", offset: frame.offset } : undefined),
      });
      endpoints.push(helper);
      const hello = { ...wire.laneHello, hostPid: process.pid };
      const old = await connect(helper.file, { ...hello, connEpoch: 99 });
      const current = await connect(helper.file, hello);
      await old.closed;
      const otherLane = h.ports.ids.id("lane");
      const otherTask = h.ports.ids.id("task");
      await registry.put({ ...registration, laneId: otherLane, taskId: otherTask });
      const other = await connect(helper.file, { ...hello, laneId: otherLane });
      await registry.revoke(registration.laneId);
      await current.closed;
      other.send({ type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" });
      await other.take(2);
      assert.partialDeepStrictEqual(other.frames, [{ type: "lane.welcome" }, { type: "lane.ack", offset: 0 }]);
      assert(isIdOf("task", registration.taskId));
      await h.commit(h.insert(registration.taskId));
      await registry.put(registration);
      const terminal = await connect(helper.file, hello);
      await h.commit({
        changes: [
          {
            op: "update",
            entity: "task",
            id: registration.taskId,
            expectedVersion: 1,
            state: "cancelled",
            decider: "rule:fixture",
          },
        ],
      });
      assert.equal(
        (await registry.read(registration.laneId)) === undefined,
        true,
        "terminal task observer must remove the helper registration",
      );
      await terminal.closed; // No further inbound frame may be required to revoke this live socket.
      other.send({ type: "lane.journal", connEpoch: 1, offset: 1, at: h.ports.clock.now(), line: "{}" });
      await other.take(3);
      assert.partialDeepStrictEqual(other.frames.at(-1), { type: "lane.ack", offset: 1 });
      return;
    }
    const slow = await connect(owner.file, wire.ownerHello);
    const healthy = await connect(owner.file, wire.ownerHello);
    for (const client of [slow, healthy]) {
      client.send({ type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["tasks"] });
      await client.take(2);
    }
    const row = h.store.snapshot(["tasks"]).rows[0];
    assert(row);
    let version = row.version;
    const change = async () => {
      await h.commit({
        changes: [
          {
            op: "update",
            entity: "task",
            id: row.id,
            expectedVersion: version++,
            decider: "rule:fixture",
            fields: { coverageGaps: Array.from({ length: 64 }, () => "x".repeat(200)) },
          },
        ],
      });
      await healthy.take(version + 1);
    };
    slow.socket.pause();
    for (let i = 0; i < 50; i += 1) await change();
    slow.socket.resume();
    await slow.take(version + 1);
    assert.deepEqual(
      slow.frames.slice(2).map(sequence),
      healthy.frames.slice(2).map(sequence),
      "drain must preserve ordered changes",
    );
    assert(drains > 0, "real socket drain must resume the subscription");
    slow.socket.pause();
    for (let i = 0; i < 950; i += 1) await change();
    slow.socket.resume();
    const slowOutcome = await Promise.race([
      slow.closed.then(() => "closed"),
      slow.take(1002).then(
        () => "unbounded",
        () => "closed",
      ),
    ]);
    assert.equal(slowOutcome, "closed", "slow reader must hit the bounded queue before all 1000 changes");
    assert.partialDeepStrictEqual(slow.frames.at(-1), {
      type: "error",
      fatal: true,
      error: { code: "unavailable", details: { resnapshotRequired: true } },
    });
    assert.equal(healthy.frames.length, 1002, "healthy client must receive every committed change");
    healthy.send({ type: "ping", nonce: 1001 });
    await healthy.take(1003);
    assert.partialDeepStrictEqual(healthy.frames.at(-1), { type: "pong", nonce: 1001 });
  } finally {
    for (const client of clients) client.close();
    await Promise.all(clients.map((client) => client.closed));
    for (const endpoint of endpoints) {
      endpoint.close();
      await endpoint.rejections.flush();
    }
    api?.close();
  }
}
