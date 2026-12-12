import { expect, test } from "bun:test";

import { Ingress } from "./ingress.ts";
import { harness } from "./testing/harness.ts";

const send = (connection: Ingress, frame: unknown) => connection.receive(Buffer.from(JSON.stringify(frame) + "\n"));
const ask = (h: ReturnType<typeof harness>) => ({
  type: "lane.tt",
  callId: h.ports.ids.id("call"),
  taskId: h.registration.taskId,
  attemptId: h.registration.attemptId,
  generation: 1,
  op: "ask",
  args: { question: "continue?" },
});
const reconnect = async (h: ReturnType<typeof harness>) => {
  const connection = new Ingress({ ...h.options, connectionId: h.ports.ids.next() });
  await send(connection, h.laneHello);
  return connection;
};

test("closing a helper aborts its tt hook signal", async () => {
  const release = Promise.withResolvers<void>();
  let observed: AbortSignal | undefined;
  let aborted = 0;
  const h = harness("helper", {
    lane: async (_actor, _frame, signal?: AbortSignal) => {
      observed = signal;
      signal?.addEventListener(
        "abort",
        () => {
          aborted += 1;
        },
        { once: true },
      );
      await release.promise;
      return undefined;
    },
  });
  await h.hello();
  await h.send(ask(h));
  try {
    h.connection.close();
    expect(observed?.aborted).toBe(true);
    expect(aborted).toBe(1);
    h.connection.close();
    expect(aborted).toBe(1);
  } finally {
    release.resolve();
    h.connection.close();
  }
});

test("reconnecting cannot obtain a fresh budget while 32 old hooks remain unsettled", async () => {
  const release = Promise.withResolvers<void>();
  let invoked = 0;
  const h = harness("helper", {
    lane: async () => {
      invoked += 1;
      await release.promise;
      return undefined;
    },
  });
  await h.hello();
  const calls = Array.from({ length: 32 }, () => ask(h));
  for (const call of calls) await h.send(call);
  const fresh = await reconnect(h);
  let other: Ingress | undefined;
  try {
    for (let i = 0; i < 32; i += 1) await send(fresh, ask(h));
    expect(invoked).toBe(32);
    expect(h.sent.at(-1)).toMatchObject({
      type: "lane.ttReply",
      error: { code: "unavailable", message: "tt_inflight_limit" },
    });
    const laneId = h.ports.ids.id("lane");
    h.rows.set(laneId, { ...h.registration, laneId });
    other = new Ingress({ ...h.options, connectionId: h.ports.ids.next() });
    await send(other, { ...h.laneHello, laneId });
    await send(other, calls[0]);
    expect(invoked).toBe(33); // Another lane has its own budget and callId namespace.
  } finally {
    other?.close();
    fresh.close();
    release.resolve();
  }
});

test("a resent in-flight callId does not invoke the hook twice after reconnect", async () => {
  const release = Promise.withResolvers<void>();
  let invoked = 0;
  const h = harness("helper", {
    lane: async (_actor, frame) => {
      if (frame.type === "lane.tt") {
        invoked += 1;
        await release.promise;
      }
      return undefined;
    },
  });
  await h.hello();
  const call = { ...ask(h), op: "report", args: { kind: "progress", summary: "first" } };
  await h.send(call);
  const fresh = await reconnect(h);
  try {
    await send(fresh, call);
    expect(h.sent.at(-1)).toMatchObject({ type: "lane.ttReply", callId: call.callId, error: { code: "conflict" } });
    expect(invoked).toBe(1);
  } finally {
    fresh.close();
    release.resolve();
  }
});

test("settling the old hook releases its lane reservation and permits callId reuse", async () => {
  const release = Promise.withResolvers<void>();
  let invoked = 0;
  const h = harness("helper", {
    lane: async (_actor, frame) => {
      if (frame.type !== "lane.tt") return undefined;
      invoked += 1;
      await release.promise;
      return { type: "lane.ttReply", callId: frame.callId, ok: true, value: { applied: true } };
    },
  });
  await h.hello();
  const call = { ...ask(h), op: "report", args: { kind: "progress", summary: "first" } };
  await h.send(call);
  const fresh = await reconnect(h);
  const journal = { type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" };
  try {
    await send(fresh, call);
    expect(h.sent.at(-1)).toMatchObject({ error: { code: "conflict" } });
    const ordered = send(fresh, journal);
    release.resolve();
    await ordered; // Runs after the old hook has actually settled, not merely received abort.
    await send(fresh, call);
    await send(fresh, { ...journal, offset: 1 });
    expect(invoked).toBe(2);
    expect(h.sent.at(-1)).toMatchObject({ type: "lane.ttReply", callId: call.callId, ok: true });
  } finally {
    release.resolve();
    fresh.close();
  }
});

test("takeover cancels queued old calls and waits for running non-ask work to settle", async () => {
  const release = Promise.withResolvers<void>();
  const started: string[] = [];
  const signals: AbortSignal[] = [];
  let firstId = "";
  const h = harness("helper", {
    lane: async (_actor, frame, signal) => {
      if (frame.type === "lane.tt") {
        started.push(frame.callId);
        signals.push(signal);
        if (frame.callId === firstId) await release.promise;
      }
      return undefined;
    },
  });
  await h.hello();
  const report = { ...ask(h), op: "report", args: { kind: "progress", summary: "work" } };
  firstId = report.callId;
  const neverRun = { ...report, callId: h.ports.ids.id("call") };
  await h.send(report);
  await h.send(neverRun);
  const fresh = await reconnect(h);
  const replacement = { ...report, callId: h.ports.ids.id("call") };
  try {
    await send(fresh, replacement);
    expect(signals[0]?.aborted).toBe(true);
    expect(started).toEqual([firstId]);
    release.resolve();
    await send(fresh, { type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" });
    expect(started).toEqual([firstId, replacement.callId]);
    expect(signals[1]?.aborted).toBe(false);
  } finally {
    release.resolve();
    fresh.close();
  }
});
