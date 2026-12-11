import { expect, test } from "bun:test";

import { Ingress } from "./ingress.ts";
import type { PresenceSink } from "./presence.ts";
import { harness } from "./testing/harness.ts";

function fixture() {
  const h = harness();
  const events: unknown[] = [];
  const sink: PresenceSink = {
    present: (id, frame) => {
      events.push({ id, frame });
    },
    disconnected: (id) => {
      events.push({ id, disconnected: true });
    },
  };
  const connection = new Ingress({ ...h.options, presence: sink });
  const send = (frame: unknown) => connection.receive(Buffer.from(`${JSON.stringify(frame)}\n`));
  return { ...h, connection, send, events };
}

test("shell full-mode presence and disconnect reach the sink once, without commands or results", async () => {
  const h = fixture();
  await h.send(h.ownerHello);
  const frame = { type: "presence", focused: true, visible: [{ entity: "approval", id: h.ports.ids.id("approval") }] };
  await h.send(frame);
  h.connection.close();
  h.connection.close();
  expect(h.events).toEqual([
    { id: h.options.connectionId, frame },
    { id: h.options.connectionId, disconnected: true },
  ]);
  expect(h.commands).toEqual([]);
  expect(h.sent.map((f) => f.type)).toEqual(["welcome"]);
});

test.each(["notifier", "devtool", "e2e", "notify-only"])(
  "presence from %s is non-fatal not_permitted",
  async (kind) => {
    const h = fixture();
    await h.send({
      ...h.ownerHello,
      ...(kind === "notify-only" ? { mode: kind } : { client: { ...h.ownerHello.client, kind } }),
    });
    await h.send({ type: "presence", focused: true, visible: [] });
    expect(h.events).toEqual([]);
    expect(h.commands).toEqual([]);
    expect(h.sent.at(-1)).toMatchObject({ type: "error", fatal: false, error: { code: "not_permitted" } });
    expect(h.connection.closed).toBe(false);
    h.connection.close();
  },
);

test("owner rotation generates the same presence disconnect and rejects later delivery", async () => {
  const h = fixture();
  await h.send(h.ownerHello);
  await h.send({ type: "presence", focused: false, visible: [] });
  h.auth.rotateOwner("ef".repeat(32));
  await h.send({ type: "presence", focused: true, visible: [] });
  expect(h.events).toHaveLength(2);
  expect(h.events.at(-1)).toMatchObject({ disconnected: true });
});

test.each(["presence", "disconnected", "close"])(
  "throwing %s cleanup never escapes or prevents other cleanup",
  async (source) => {
    const h = harness();
    const calls: string[] = [];
    const cleanup = (name: string) => {
      calls.push(name);
      if (source === name) throw new Error("fixture cleanup failure");
    };
    const connection = new Ingress({
      ...h.options,
      presence: { present: () => {}, disconnected: () => cleanup("presence") },
      hooks: { ...h.hooks, disconnected: () => cleanup("disconnected"), close: () => cleanup("close") },
    });
    await connection.receive(Buffer.from(JSON.stringify(h.ownerHello) + "\n"));
    await connection.receive(Buffer.from(JSON.stringify({ type: "presence", focused: true, visible: [] }) + "\n"));
    expect(() => connection.close()).not.toThrow();
    expect(calls).toEqual(["presence", "disconnected", "close"]);
    expect(() => connection.close()).not.toThrow();
    expect(calls).toHaveLength(3);
    const healthy = fixture();
    await healthy.send(healthy.ownerHello);
    await healthy.send({ type: "presence", focused: false, visible: [] });
    expect(healthy.events).toHaveLength(1);
    healthy.connection.close();
    h.connection.close();
  },
);
