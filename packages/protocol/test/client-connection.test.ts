import { describe, expect, test } from "bun:test";

import { HEARTBEAT, backoffDelay } from "../src/index.ts";
import { flush } from "./support/fakes.ts";
import { CORE_FRAMES } from "./support/fixtures.ts";
import { harness } from "./support/harness.ts";

test("connects: hello, welcome, then connected", async () => {
  const { port, client, connect } = harness();
  expect(client.connection.state).toBe("reconnecting");
  await connect();
  expect(port.types()).toEqual(["hello"]);
  expect(client.connection).toEqual({ state: "connected", staleSince: null });
});

test("bridged hello carries token null; token auth carries the token", async () => {
  const bridged = harness();
  await bridged.connect();
  expect(bridged.port.sent[0]).toMatchObject({
    type: "hello",
    token: null,
    mode: "full",
    protocolVersion: { major: 1, minor: 0 },
  });
  const direct = harness({ kind: "token", token: () => "owner-token" });
  await direct.connect();
  expect(direct.port.sent[0]).toMatchObject({ type: "hello", token: "owner-token" });
});

test("connection loss: connected -> reconnecting at once, data marked stale, retry after 250 ms", async () => {
  const { port, scheduler, client, connect } = harness();
  await connect();
  scheduler.advance(1234);
  port.drop();
  expect(client.connection).toEqual({ state: "reconnecting", staleSince: "2025-12-06T05:46:41.234Z" });
  expect(scheduler.pending()).toEqual([250]);
  scheduler.advance(250);
  expect(port.opens).toBe(2);
  await connect();
  expect(client.connection.state).toBe("connected");
});

test("backoff doubles from 250 ms to a 5000 ms cap", () => {
  expect([0, 1, 2, 3, 4, 5, 9].map(backoffDelay)).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000]);
});

test("three consecutive failures -> disconnected; attempts continue at the cap", async () => {
  const { port, scheduler, client, connect } = harness();
  await connect();
  port.outcomes = ["error", "error", "error", "error", "error"];
  port.drop();
  const delays: number[] = [];
  const states: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const [delay = -1] = scheduler.pending();
    delays.push(delay);
    scheduler.advance(delay);
    await flush();
    states.push(client.connection.state);
  }
  expect(delays).toEqual([250, 500, 1000, 5000, 5000]);
  expect(states).toEqual(["reconnecting", "reconnecting", "disconnected", "disconnected", "disconnected"]);
  scheduler.advance(5000);
  await connect();
  expect(client.connection).toEqual({ state: "connected", staleSince: null });
});

test("no listener -> disconnected at once (core not running); retries at the cap", async () => {
  const { port, scheduler, client } = harness();
  port.drop("no_listener");
  expect(client.connection.state).toBe("disconnected");
  expect(client.connection.reason).toBeUndefined();
  expect(scheduler.pending()).toEqual([5000]);
  await flush();
});

describe("protocol mismatch stops automatic attempts", () => {
  test.each([
    [
      "error frame",
      { type: "error", error: { code: "protocol_mismatch", message: "m", retryable: false }, fatal: true },
    ],
    ["welcome with another major", { ...CORE_FRAMES.welcome, protocolVersion: { major: 2, minor: 0 } }],
  ])("%s", async (_name, frame) => {
    const { port, scheduler, client } = harness();
    await flush();
    port.deliver(frame);
    expect(client.connection).toMatchObject({ state: "disconnected", reason: "version_mismatch" });
    scheduler.advance(600_000);
    await flush();
    expect(port.opens).toBe(1);
    expect(scheduler.pending()).toEqual([]);
  });
});

test("heartbeat: ping after 10 s of silence; no pong within 3 s -> connection lost", async () => {
  const { port, scheduler, client, connect } = harness();
  await connect();
  scheduler.advance(HEARTBEAT.idleMs - 1);
  expect(port.types(1)).toEqual([]);
  scheduler.advance(1);
  expect(port.sent.at(-1)).toEqual({ type: "ping", nonce: 1 });
  scheduler.advance(HEARTBEAT.pongTimeoutMs);
  expect(port.closes).toBe(1);
  expect(client.connection.state).toBe("reconnecting");
});

test("any inbound frame resets the heartbeat", async () => {
  const { port, scheduler, connect } = harness();
  await connect();
  scheduler.advance(9000);
  port.deliver(CORE_FRAMES.pong);
  scheduler.advance(9000);
  expect(port.types(1)).toEqual([]);
});

test("a fatal error frame closes and reconnects", async () => {
  const { port, client, connect } = harness();
  await connect();
  port.deliver({ type: "error", error: { code: "malformed_frame", message: "m", retryable: false }, fatal: true });
  expect(port.closes).toBe(1);
  expect(client.connection.state).toBe("reconnecting");
});

test("close stops everything and settles pending commands", async () => {
  const { port, scheduler, client, connect } = harness();
  await connect();
  const pending = client.send("task.cancel", { taskId: "task_01JF3Q5Z8X9T2W4V6R7S8M0N1P" });
  client.close();
  expect(await pending).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(await client.send("task.cancel", { taskId: "task_01JF3Q5Z8X9T2W4V6R7S8M0N1P" })).toMatchObject({ ok: false });
  scheduler.advance(60_000);
  expect(port.opens).toBe(1);
});
