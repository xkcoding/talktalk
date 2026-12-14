import assert from "node:assert/strict";
import { readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { CoreFrame, CoreToLaneFrame, FrameDecoder, parseFrame } from "@talktalk/protocol";

import { Authenticator } from "../auth.ts";
import { nativeBindIO } from "../bind-native.ts";
import { bindEndpoint } from "../bind.ts";
import { HelperRegistry } from "../helper-registry.ts";
import { createServer } from "../internal-server.ts";
import { nativeListener } from "../listener-native.ts";
import { CommandReceipts } from "../receipts.ts";
import { serveEndpoint, type ServerOptions } from "../server.ts";
import { UnixClient } from "./client.ts";
import { harness } from "./harness.ts";
import { extraCheck } from "./native-extra.ts";
import { SOCKET_ROOT_MARKER } from "./socket-root.ts";
import { startupRace } from "./startup-race.ts";
import { transportStore } from "./store.ts";

async function exchange(file: string, frames: unknown[], count: number): Promise<unknown[]> {
  const socket = net.connect(file);
  const decoder = new FrameDecoder(1024 * 1024);
  const results: unknown[] = [];
  return new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.on("connect", () => {
      socket.write(frames.map((f) => `${JSON.stringify(f)}\n`).join(""));
    });
    socket.on("data", (data: Buffer) => {
      for (const event of decoder.push(data)) {
        if (event.kind === "error") {
          socket.destroy();
          reject(new Error(event.error.code));
          return;
        }
        const decoded = parseFrame(CoreFrame, event.line);
        const lane = parseFrame(CoreToLaneFrame, event.line);
        if (!decoded.ok && !lane.ok) {
          socket.destroy();
          reject(new Error("invalid_server_frame"));
          return;
        }
        results.push(decoded.ok ? decoded.frame : lane.ok ? lane.frame : null);
      }
      if (results.length >= count) socket.end();
    });
    socket.on("close", () => (results.length >= count ? resolve(results) : reject(new Error("early_server_close"))));
  });
}

async function serverCheck(root: string, scenario = "server") {
  const h = transportStore(1, path.join(root, "store.sqlite"));
  const wire = harness("helper");
  const uid = statSync(root).uid;
  const taskId = h.ports.ids.id("task");
  await h.commit(h.insert(taskId));
  const registration = { ...wire.registration, uid, hostPid: process.pid };
  const registry = new HelperRegistry(h.store);
  await registry.put(registration);
  const auth = new Authenticator(uid, String(wire.ownerHello.token), registry, h.ports);
  const commands = new CommandReceipts(h.store, (v) => wire.hooks.safe(v));
  commands.register("task.cancel", () => ({
    result: {},
    changes: [
      { op: "update", entity: "task", id: taskId, expectedVersion: 1, state: "cancelled", decider: "rule:fixture" },
    ],
  }));
  const command = { type: "command", commandId: h.ports.ids.id("cmd"), name: "task.cancel", args: { taskId } };
  const base: Omit<ServerOptions, "endpoint"> = {
    root,
    uid,
    auth,
    ports: h.ports,
    bootId: h.ports.ids.id("boot"),
    coreVersion: "0.1.0",
    store: h.store,
    projection: h.projected,
    commands,
    authority: { owns: () => true, stale: () => Promise.resolve(false) },
    safe: (v) => wire.hooks.safe(v),
    lane: () => Promise.resolve(undefined),
    laneWelcome: (principal) => {
      assert.equal(principal.registration.hostPid, process.pid);
      return Promise.resolve(-1);
    },
  };
  let owner: Awaited<ReturnType<typeof serveEndpoint>> | undefined, helper: typeof owner;
  if (scenario === "startup-race") {
    try {
      await startupRace(base);
    } finally {
      wire.connection.close();
      h.store.close();
    }
    return;
  }
  if (scenario === "public-options") {
    let called = false;
    const options = Object.assign({}, base, {
      endpoint: "owner" as const,
      peerInspection: () => {
        called = true;
        return undefined;
      },
    });
    try {
      owner = await serveEndpoint(options);
    } catch {
      /* Assertion below diagnoses override use. */
    } finally {
      owner?.close();
      wire.connection.close();
      h.store.close();
    }
    assert.equal(called, false, "production options must not override kernel peer inspection");
    assert(owner);
    return;
  }
  if (scenario === "unsupported") {
    let code: unknown;
    try {
      owner = await createServer(() => undefined)({ ...base, endpoint: "owner" });
    } catch (error) {
      code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    } finally {
      owner?.close();
      wire.connection.close();
      h.store.close();
    }
    assert.equal(code, "unsupported_peer_check", "startup must expose the typed owner repair condition");
    return;
  }

  const clients: UnixClient[] = [];
  try {
    if (scenario === "rejected-peer") {
      let calls = 0;
      owner = await createServer(() => {
        calls += 1;
        return calls === 1 ? { uid, pid: process.pid, sandbox: "clear" as const } : undefined;
      })({ ...base, endpoint: "owner" });
      const client = new UnixClient(owner.file);
      clients.push(client);
      await client.ready;
      client.send(wire.ownerHello);
      await client.closed;
      assert.equal(client.frames.length, 0, "uninspectable peers must be rejected at accept without hello output");
      return;
    }
    if (["inet", "stale", "revocation", "pressure", "oversized", "tt-progress"].includes(scenario)) {
      await extraCheck(scenario, base, h, wire, registry, registration);
      return;
    }
    owner = await serveEndpoint({ ...base, endpoint: "owner" });
    helper = await serveEndpoint({ ...base, endpoint: "helper" });
    if (scenario === "admission") {
      for (let i = 0; i < 128; i += 1) {
        const client = new UnixClient(i === 127 ? helper.file : owner.file);
        clients.push(client);
        await client.ready;
        client.send(i === 127 ? { ...wire.laneHello, hostPid: process.pid } : wire.ownerHello);
        await client.take(1);
      }
      const excess = new UnixClient(helper.file);
      clients.push(excess);
      await excess.ready;
      excess.send({ ...wire.laneHello, hostPid: process.pid });
      const outcome = await Promise.race([
        excess.take(1).then(
          () => "admitted",
          () => "closed",
        ),
        excess.closed.then(() => "closed"),
      ]);
      assert.equal(outcome, "closed", "both endpoints must share the 128-connection cap");
      assert.equal(excess.frames.length, 0);
      assert.equal(helper.rejections.snapshot().at(-1)?.code, "connection_limit");
      const released = clients[0];
      assert(released);
      released.close();
      await released.closed;
      const replacement = new UnixClient(owner.file);
      clients.push(replacement);
      await replacement.ready;
      replacement.send(wire.ownerHello);
      const admitted = await replacement.take(1).then(
        () => "welcome",
        () => "closed",
      );
      assert.equal(admitted, "welcome", "closing a client must release its global socket slot");
      await helper.rejections.flush();
      assert.equal(h.store.auditTrail("transport.rejected", "helper").at(-1)?.reason, "connection_limit");
      return;
    }
    assert.equal(statSync(path.join(root, "run")).mode & 0o777, 0o700);
    for (const file of [owner.file, helper.file]) {
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(statSync(file).uid, uid);
    }
    const frames = await exchange(
      owner.file,
      [wire.ownerHello, { type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["tasks"] }, command],
      4,
    );
    assert.partialDeepStrictEqual(frames, [
      { type: "welcome" },
      { type: "snapshot", rows: [{ entity: "task", state: "queued" }] },
      { type: "changed", row: { entity: "task", state: "cancelled" } },
      { type: "result", ok: true, receipt: { duplicate: false } },
    ]);
    assert.partialDeepStrictEqual(await exchange(owner.file, [wire.ownerHello, command], 2), [
      { type: "welcome" },
      { type: "result", ok: true, receipt: { duplicate: true } },
    ]);
    assert.partialDeepStrictEqual(
      await exchange(owner.file, [{ ...wire.ownerHello, token: wire.laneHello.laneToken }], 1),
      [{ type: "error", error: { code: "unauthorized" } }],
    );
    await owner.rejections.flush();
    assert.equal(h.store.auditTrail("transport.rejected", "owner").at(-1)?.reason, "unauthorized");
    assert.partialDeepStrictEqual(await exchange(helper.file, [{ ...wire.laneHello, hostPid: process.pid }], 1), [
      { type: "lane.welcome" },
    ]);
    assert.partialDeepStrictEqual(await exchange(helper.file, [{ ...wire.laneHello, hostPid: process.pid + 1 }], 1), [
      { type: "error", error: { code: "unauthorized" } },
    ]);
    // A second instance cannot unlink or replace this live socket.
    let refused = false;
    try {
      await serveEndpoint({ ...base, endpoint: "owner" });
    } catch {
      refused = true;
    }
    assert.equal(refused, true);
    assert.partialDeepStrictEqual(await exchange(owner.file, [wire.ownerHello], 1), [{ type: "welcome" }]);
  } finally {
    for (const client of clients) client.close();
    await Promise.all(clients.map((client) => client.closed));
    owner?.close();
    helper?.close();
    await owner?.rejections.flush();
    await helper?.rejections.flush();
    wire.connection.close();
    h.store.close();
  }
}

async function cleanupCheck(root: string) {
  const binding = await bindEndpoint({
    root,
    endpoint: "owner",
    uid: statSync(root).uid,
    authority: { owns: () => true, stale: () => Promise.resolve(false) },
    io: nativeBindIO((file) =>
      nativeListener(
        file,
        (socket) => socket.end(),
        () => {},
      ),
    ),
  });
  unlinkSync(binding.file);
  writeFileSync(binding.file, "replacement", { mode: 0o600 });
  binding.close();
  assert.equal(readFileSync(binding.file, "utf8"), "replacement");
}

const root = process.argv[2];
assert(root && path.isAbsolute(root));
const name = path.basename(root);
assert(name.startsWith(SOCKET_ROOT_MARKER) && /^[A-Za-z0-9]{6}$/.test(name.slice(SOCKET_ROOT_MARKER.length)));
if (process.argv[3] === "server") await serverCheck(root);
else if (process.argv[3] === "unsupported") await serverCheck(root, "unsupported");
else if (
  [
    "admission",
    "rejected-peer",
    "inet",
    "stale",
    "revocation",
    "pressure",
    "public-options",
    "startup-race",
    "oversized",
    "tt-progress",
  ].includes(process.argv[3] ?? "")
)
  await serverCheck(root, process.argv[3]);
else if (process.argv[3] === "cleanup") await cleanupCheck(root);
else throw new Error("unknown_native_check");
console.log("native-check: PASS");
