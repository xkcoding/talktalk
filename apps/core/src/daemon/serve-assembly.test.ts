import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { isPlainObject, PROTOCOL_VERSION } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { macPeerAPI } from "../transport/peer-native.ts";
import { UnixClient } from "../transport/testing/client.ts";
import { assemblyEntry } from "./assembly-fixture.ts";
import { connect, shortRoot } from "./service-fixture.ts";

const frame = {
  type: "presence",
  focused: true,
  visible: [{ entity: "approval", id: fakePorts(6).ids.id("approval") }],
};

async function refused(root: string, token: string, hello: boolean) {
  const client = new UnixClient(path.join(root, "run/core.sock"));
  try {
    await client.ready;
    if (hello)
      client.send({
        type: "hello",
        client: { kind: "shell", version: "0.1.0" },
        mode: "notify-only",
        protocolVersion: PROTOCOL_VERSION,
        token,
      });
    client.send(frame);
    await client.take(hello ? 2 : 1);
    expect(client.frames.at(-1)).toMatchObject({
      type: "error",
      error: { code: hello ? "not_permitted" : "hello_required" },
    });
  } finally {
    client.close();
  }
}

async function exercise(sink: boolean) {
  // Leave room for run/core.sock within Darwin's 104-byte sun_path.
  const root = shortRoot();
  const ready = Promise.withResolvers<void>(),
    disconnected = Promise.withResolvers<void>();
  const events: Record<string, unknown>[] = [];
  const child = Bun.spawn([process.execPath, assemblyEntry, root, sink ? "sink" : "none"], {
    env: { ...process.env, HOME: root },
    ipc(message) {
      if (!isPlainObject(message)) return;
      if (message["type"] === "ready") return ready.resolve();
      events.push(message);
      if (message["type"] === "disconnected") disconnected.resolve();
    },
    onExit() {
      const log = path.join(root, "Library/Logs/talktalk/last-failure.json");
      ready.reject(new Error(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "early exit"));
    },
  });
  try {
    await ready.promise;
    const token = fs.readFileSync(path.join(root, "run/owner.token"), "utf8");
    if (sink) {
      await refused(root, token, false);
      await refused(root, token, true);
    }
    const { client, welcome, snapshot } = await connect(root);
    try {
      const ports = fakePorts(42);
      expect(welcome.bootId).toBe(ports.ids.id("boot"));
      expect(welcome.serverTime).toBe(ports.clock.now());
      client.send(frame);
      if (sink) {
        client.send({ type: "ping", nonce: 1 });
        await client.take(3);
        expect({
          titles: snapshot.rows.map((row) => row.entity === "task" && row.title),
          reply: client.frames[2],
        }).toEqual({ titles: ["native", "projected"], reply: { type: "pong", nonce: 1 } });
        const commandId = fakePorts(55).ids.id("cmd");
        client.send({ type: "command", commandId, name: "task.retry", args: { taskId: fakePorts(81).ids.id("task") } });
        await client.take(5);
        expect(client.frames.slice(3)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: "changed",
              row: expect.objectContaining({ title: "updated", version: 2 }),
            }),
            expect.objectContaining({
              type: "result",
              commandId,
              ok: true,
              value: expect.objectContaining({ generation: 2 }),
            }),
          ]),
        );
      } else {
        await client.take(3);
        expect(client.frames[2]).toMatchObject({ type: "error", error: { code: "unavailable" } });
      }
    } finally {
      client.close();
    }
    if (sink) {
      await disconnected.promise;
      const connectionId = events[0]?.["connectionId"];
      expect(typeof connectionId).toBe("string");
      expect(events).toEqual([
        { type: "present", connectionId, frame },
        { type: "disconnected", connectionId },
      ]);
    }
    child.kill("SIGTERM");
    expect(await child.exited).toBe(0);
    return token;
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    fs.rmSync(root, { force: true, recursive: true });
  }
}

test("owner projection, command receipts, authenticated presence and independent tokens", async () => {
  if (process.platform !== "darwin") {
    expect(() => macPeerAPI()).toThrow("unsupported_peer_check");
    return;
  }
  const first = await exercise(true);
  const second = await exercise(false);
  expect(first === second).toBe(false);
}, 15000);

test("a builder overwriting system random bytes cannot choose the owner token", () => {
  const root = shortRoot();
  try {
    const child = Bun.spawnSync([process.execPath, assemblyEntry, root, "overwrite"], {
      env: { ...process.env, HOME: root },
    });
    if (process.platform === "darwin") expect(child.exitCode).toBe(0);
    const token = fs.readFileSync(path.join(root, "run/owner.token"), "utf8");
    expect(token === "0".repeat(64)).toBe(false);
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
});
