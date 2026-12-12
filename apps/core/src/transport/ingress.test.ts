import { expect, test } from "bun:test";

import { FRAME_LIMITS } from "@talktalk/protocol";

import { Ingress } from "./ingress.ts";
import { RejectionLog } from "./rejections.ts";
import { harness } from "./testing/harness.ts";

test.each(["command", "subscribe", "ping"])("pre-auth %s never reaches service", async (type) => {
  const h = harness();
  const frame =
    type === "command"
      ? h.command()
      : type === "subscribe"
        ? { type, subscriptionId: h.ports.ids.id("sub"), topics: ["tasks"] }
        : { type, nonce: 1 };
  await h.send(frame);
  expect(h.sent).toMatchObject([{ type: "error", error: { code: "hello_required" }, fatal: true }]);
  expect([h.commands.length, h.subscriptions.length, h.closes()]).toEqual([0, 0, 1]);
});

test.each([true, false])(
  "INV-PROTOCOL-004 major mismatch discloses versions only after authentication (valid=%s)",
  async (valid) => {
    const h = harness();
    await h.send({
      ...h.ownerHello,
      token: valid ? h.ownerHello.token : "ef".repeat(32),
      protocolVersion: { major: 2, minor: 0 },
    });
    expect(h.sent).toMatchObject([
      { type: "error", error: { code: valid ? "protocol_mismatch" : "unauthorized" }, fatal: true },
    ]);
    expect(JSON.stringify(h.sent)).not.toContain(String(h.ownerHello.token));
    if (!valid) expect(JSON.stringify(h.sent)).not.toContain("major");
    expect(h.closes()).toBe(1);
  },
);

test("fragmented UTF-8 NDJSON and pipelined command derive actor from the authenticated peer", async () => {
  const h = harness();
  const cmd = { ...h.command(), actor: { kind: "helper" }, extra: "中文" };
  const bytes = Buffer.from(`${JSON.stringify(h.ownerHello)}\n${JSON.stringify(cmd)}\n`);
  for (const byte of bytes) await h.connection.receive(new Uint8Array([byte]));
  expect(h.sent.map((f) => f.type)).toEqual(["welcome", "result"]);
  expect(h.commands).toMatchObject([{ actor: { kind: "owner", uid: 501, pid: 80 }, name: "task.cancel" }]);
  expect(h.commands[0]).not.toHaveProperty("extra");
});

test("notify-only commands and topics cannot widen authority", async () => {
  const h = harness();
  await h.send({ ...h.ownerHello, mode: "notify-only" });
  await h.send(h.command());
  await h.send({ type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["tasks"] });
  await h.send({ type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["attention"] });
  expect(h.commands).toHaveLength(0);
  expect(h.subscriptions).toHaveLength(1);
  expect(h.sent.slice(1)).toMatchObject([
    { type: "result", error: { code: "not_permitted" } },
    { type: "error", fatal: false },
  ]);
});

test.each(["unknown", "invalid args", "credential", "secret"])(
  "owner %s input is refused before command routing",
  async (variant) => {
    const h = harness();
    await h.hello();
    const cmd = h.command();
    await h.send(
      variant === "unknown"
        ? { ...cmd, name: "unknown" }
        : variant === "invalid args"
          ? { ...cmd, args: {} }
          : variant === "credential"
            ? { ...cmd, name: "credential.set", args: { value: "fixture" } }
            : { ...cmd, args: { taskId: "private-fixture" } },
    );
    expect(h.commands).toHaveLength(0);

    expect(JSON.stringify(h.sent)).not.toContain("private-fixture");
    expect(h.sent.at(-1)?.type).not.toBe("welcome");
  },
);

test.each(["cross task", "cross attempt", "generation", "owner op", "epoch", "owner frame"])(
  "helper rejects %s before C7 delivery",
  async (variant) => {
    const h = harness("helper");
    await h.hello();
    const r = h.registration;
    const frame = {
      type: "lane.tt",
      callId: h.ports.ids.id("call"),
      taskId: r.taskId,
      attemptId: r.attemptId,
      generation: r.generation,
      op: "report",
      args: { text: "fixture" },
    };
    await h.send(
      variant === "cross task"
        ? { ...frame, taskId: h.ports.ids.id("task") }
        : variant === "cross attempt"
          ? { ...frame, attemptId: h.ports.ids.id("attempt") }
          : variant === "generation"
            ? { ...frame, generation: 2 }
            : variant === "owner op"
              ? { ...frame, op: "task.accept" }
              : variant === "epoch"
                ? { type: "lane.exited", connEpoch: 2, code: 0, signal: null, at: h.ports.clock.now() }
                : h.command(),
    );
    expect(h.lanes).toHaveLength(0);
    expect(h.commands).toHaveLength(0);
    expect(h.sent.at(-1)?.type).not.toBe("lane.welcome");
  },
);

test("helper journal reaches only its verified principal; revoked session delivers nothing further", async () => {
  const h = harness("helper");
  await h.hello();
  const frame = { type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" };
  await h.send(frame);
  expect(h.lanes).toMatchObject([{ actor: { registration: { laneId: h.registration.laneId } }, frame }]);
  h.rows.clear();
  await h.send({ ...frame, offset: 1 });
  expect(h.lanes).toHaveLength(1);
  expect(h.closes()).toBe(1);
});

test("hello timeout uses injected monotonic scheduler and cannot be reset by partial input", async () => {
  const h = harness();
  await h.connection.receive(Buffer.from("{"));
  h.ports.time.advance(4999);
  expect(h.closes()).toBe(0);
  h.ports.time.advance(1);
  expect(h.closes()).toBe(1);
  await h.hello();
  expect(h.sent.map((f) => f.type)).toEqual(["error"]);
});

test.each(["oversized", "malformed", "invalid utf8"])("bounded ingress closes on %s", async (variant) => {
  const h = harness();
  const bytes =
    variant === "oversized"
      ? new Uint8Array(FRAME_LIMITS.owner + 1).fill(32)
      : variant === "malformed"
        ? Buffer.from("{broken\n")
        : new Uint8Array([0xff, 0x0a]);
  await h.connection.receive(bytes);
  expect(h.closes()).toBe(1);
  expect(h.commands).toHaveLength(0);
});

test("post-auth unknown fields/types follow C0 compatibility without echoing raw data", async () => {
  const h = harness();
  await h.send({ ...h.ownerHello, extension: "ignored" });
  await h.send({ type: "private-fixture" });
  await h.send({ type: "ping", nonce: 3 });
  expect(h.sent).toMatchObject([
    { type: "welcome" },
    { type: "error", fatal: false, error: { code: "unknown_message_type" } },
    { type: "pong", nonce: 3 },
  ]);
  expect(JSON.stringify(h.sent)).not.toContain("private-fixture");
});

test("one read containing 65 valid pings preserves every ordered response", async () => {
  const h = harness();
  await h.hello();
  await h.connection.receive(
    Buffer.from(Array.from({ length: 65 }, (_, nonce) => JSON.stringify({ type: "ping", nonce }) + "\n").join("")),
  );
  expect(h.sent.filter((f) => f.type === "pong").map((f) => f.nonce)).toEqual(Array.from({ length: 65 }, (_, i) => i));
  expect(h.connection.closed).toBe(false);
  h.connection.close();
});

test("a blocked handler applies producer backpressure while retaining accepted frames", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const h = harness("owner", {
    command: async (_actor, commandId) => {
      entered.resolve();
      await release.promise;
      return {
        type: "result",
        commandId,
        ok: true,
        value: {},
        receipt: { commandId, seq: 1, at: h.ports.clock.now(), duplicate: false },
      };
    },
  });
  await h.hello();
  const first = h.connection.receive(
    Buffer.from(
      JSON.stringify(h.command()) +
        "\n" +
        Array.from({ length: 65 }, (_, nonce) => JSON.stringify({ type: "ping", nonce }) + "\n").join(""),
    ),
  );
  try {
    // Pre-fix floods close before the handler is even entered; do not wait on that signal.
    expect(h.connection.closed).toBe(false);
    await entered.promise;
    const rejected = await h.send({ type: "ping", nonce: 100 }).then(
      () => "",
      (error) => String(error),
    );
    expect(rejected).toContain("ingress_backpressure");
    expect(h.sent.filter((f) => f.type === "pong")).toHaveLength(0);
  } finally {
    release.resolve();
    await first;
  }
  expect(h.sent.filter((f) => f.type === "pong")).toHaveLength(65);
  h.connection.close();
});

test("helper journal uses C0 lane limit while owner ingress stays at 1 MiB", async () => {
  const h = harness("helper");
  await h.hello();
  await h.send({
    type: "lane.journal",
    connEpoch: 1,
    offset: 0,
    at: h.ports.clock.now(),
    line: "x".repeat(2 * FRAME_LIMITS.owner),
  });
  expect(h.lanes).toHaveLength(1);
  expect(h.connection.closed).toBe(false);
  await h.connection.receive(new Uint8Array(FRAME_LIMITS.lane + 1).fill(32));
  expect(h.sent.at(-1)).toMatchObject({ type: "error", error: { code: "frame_too_large" } });
  expect(h.connection.closed).toBe(true);
});

test("laneWelcome receives metadata without raw token or token property", async () => {
  let observed: unknown;
  const h = harness("helper", {
    laneWelcome: (_actor, hello) => {
      observed = hello;
      return Promise.resolve(-1);
    },
  });
  await h.hello();
  expect(observed).not.toHaveProperty("laneToken");
  expect(JSON.stringify(observed)).not.toContain(h.laneHello.laneToken);
  expect(observed).toMatchObject({ laneId: h.laneHello.laneId, connEpoch: 1 });
  h.connection.close();
});

test("internal helper snapshots cannot be subscribed to over the wire", async () => {
  const h = harness();
  await h.hello();
  await h.send({ type: "subscribe", subscriptionId: h.ports.ids.id("sub"), topics: ["internal.transport.helpers"] });
  expect(h.subscriptions).toHaveLength(0);
  expect(h.sent.at(-1)).toMatchObject({ type: "error", error: { code: "invalid_args" } });
  h.connection.close();
});

test.each(["owner", "helper"] as const)(
  "INV-DISPATCH-002 %s token confusion emits a redacted rejection record",
  async (endpoint) => {
    const h = harness(endpoint);
    const records: unknown[] = [];
    const connection = new Ingress({
      ...h.options,
      rejections: {
        record: (record: unknown) => {
          records.push(record);
        },
      },
    });
    const frame =
      endpoint === "owner"
        ? { ...h.ownerHello, token: h.laneHello.laneToken }
        : { ...h.laneHello, laneToken: h.ownerHello.token };
    await connection.receive(Buffer.from(JSON.stringify(frame) + "\n"));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      type: "transport.rejected",
      endpoint,
      code: "unauthorized",
      connectionId: h.options.connectionId,
    });
    expect(JSON.stringify(records)).not.toContain(String(h.ownerHello.token));
    expect(JSON.stringify(records)).not.toContain(h.laneHello.laneToken);
    expect(records[0]).not.toHaveProperty("laneId");
    connection.close();
    h.connection.close();
  },
);

test("rejection records are bounded and retain only server metadata", async () => {
  const h = harness("helper");
  const log = new RejectionLog();
  const connection = new Ingress({ ...h.options, rejections: log });
  await connection.receive(Buffer.from(JSON.stringify(h.laneHello) + "\n"));
  for (let i = 0; i < 140; i += 1) {
    await connection.receive(
      Buffer.from(
        JSON.stringify({
          type: "lane.tt",
          callId: h.ports.ids.id("call"),
          taskId: h.ports.ids.id("task"),
          attemptId: h.registration.attemptId,
          generation: 1,
          op: "report",
          args: { text: "synthetic refusal payload" },
        }) + "\n",
      ),
    );
  }
  expect(log.snapshot()).toHaveLength(128);
  expect(log.snapshot()[0]).toMatchObject({ code: "lane_mismatch" });
  expect(JSON.stringify(log.snapshot())).not.toContain("synthetic refusal payload");
  expect(h.lanes).toHaveLength(0);
  connection.close();
  h.connection.close();
});
