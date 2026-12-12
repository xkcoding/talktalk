import { expect, test } from "bun:test";

import { Ingress, type IngressHooks, type WireFrame } from "./ingress.ts";
import { harness } from "./testing/harness.ts";

const deliver = (connection: Ingress, value: unknown) => connection.receive(Buffer.from(JSON.stringify(value) + "\n"));

test("new authenticated helper fences a concurrent welcome regardless of client connEpoch", async () => {
  const h = harness("helper");
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const oldFrames: WireFrame[] = [],
    freshFrames: WireFrame[] = [];
  const old = new Ingress({
    ...h.options,
    hooks: {
      ...h.hooks,
      send: (f) => {
        oldFrames.push(f);
      },
      laneWelcome: async () => {
        entered.resolve();
        await release.promise;
        return -1;
      },
    },
  });
  const fresh = new Ingress({
    ...h.options,
    connectionId: h.ports.ids.next(),
    hooks: {
      ...h.hooks,
      send: (f) => {
        freshFrames.push(f);
      },
    },
  });
  const pending = deliver(old, { ...h.laneHello, connEpoch: 999 });
  try {
    await entered.promise;
    await deliver(fresh, { ...h.laneHello, connEpoch: 1 });
    expect(old.closed).toBe(true);
    expect(fresh.closed).toBe(false);
  } finally {
    release.resolve();
    await pending;
  }
  expect(oldFrames).toHaveLength(0);
  expect(freshFrames.map((f) => f.type)).toEqual(["lane.welcome"]);
  await deliver(old, { type: "lane.journal", connEpoch: 999, offset: 0, at: h.ports.clock.now(), line: "{}" });
  await deliver(fresh, { type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" });
  expect(h.lanes).toHaveLength(1);
  old.close();
  fresh.close();
  h.connection.close();
});

test("slow laneWelcome remains subject to the five-second hello deadline", async () => {
  const h = harness("helper");
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const sent: WireFrame[] = [];
  const connection = new Ingress({
    ...h.options,
    hooks: {
      ...h.hooks,
      send: (frame) => {
        sent.push(frame);
      },
      laneWelcome: async () => {
        entered.resolve();
        await release.promise;
        return -1;
      },
    },
  });
  const pending = deliver(connection, h.laneHello);
  await entered.promise;
  h.ports.time.advance(5000);
  expect(connection.closed).toBe(true);
  release.resolve();
  await pending;
  expect(sent.map((f) => f.type)).toEqual(["error"]);
  expect(sent[0]).toMatchObject({ error: { code: "timeout" } });
  h.connection.close();
});

test("a late helper handler observes the server lease revoked after takeover", async () => {
  const h = harness("helper");
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let actor: Parameters<IngressHooks["lane"]>[0] | undefined;
  const first = new Ingress({
    ...h.options,
    hooks: {
      ...h.hooks,
      lane: async (value) => {
        actor = value;
        entered.resolve();
        await release.promise;
        return { type: "lane.ack", offset: 0 };
      },
    },
  });
  const second = new Ingress({ ...h.options, connectionId: h.ports.ids.next() });
  await deliver(first, h.laneHello);
  const pending = deliver(first, {
    type: "lane.journal",
    connEpoch: 1,
    offset: 0,
    at: h.ports.clock.now(),
    line: "{}",
  });
  try {
    await entered.promise;
    expect(actor).toHaveProperty("connection.current");
    await deliver(second, h.laneHello);
    expect(actor?.connection.current()).toBe(false);
  } finally {
    release.resolve();
    await pending;
    first.close();
    second.close();
    h.connection.close();
  }
  expect(h.sent.filter((f) => f.type === "lane.ack")).toHaveLength(0);
});
