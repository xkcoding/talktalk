import { expect, test } from "bun:test";

import { harness } from "./testing/harness.ts";

test("a pending ask does not block following journal delivery and ack", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const h = harness("helper", {
    lane: async (_actor, frame) => {
      if (frame.type === "lane.tt") {
        entered.resolve();
        await release.promise;
        return { type: "lane.ttReply", callId: frame.callId, ok: true, value: { answer: "yes" } };
      }
      return frame.type === "lane.journal" ? { type: "lane.ack", offset: frame.offset } : undefined;
    },
  });
  await h.hello();
  const pending = h.send({
    type: "lane.tt",
    callId: h.ports.ids.id("call"),
    taskId: h.registration.taskId,
    attemptId: h.registration.attemptId,
    generation: 1,
    op: "ask",
    args: { question: "continue?", timeoutMs: 86_400_000 },
  });
  try {
    await entered.promise;
    await pending;
    const outcome = await h
      .send({ type: "lane.journal", connEpoch: 1, offset: 0, at: h.ports.clock.now(), line: "{}" })
      .then(
        () => "delivered",
        (error: unknown) => String(error),
      );
    expect(outcome).toBe("delivered");
    expect(h.sent.at(-1)).toMatchObject({ type: "lane.ack", offset: 0 });
  } finally {
    release.resolve();
    await pending;
    h.connection.close();
  }
});

test("pending tt calls are bounded and duplicate IDs never dispatch twice", async () => {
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
  const call = {
    type: "lane.tt",
    callId: h.ports.ids.id("call"),
    taskId: h.registration.taskId,
    attemptId: h.registration.attemptId,
    generation: 1,
    op: "ask",
    args: { question: "continue?" },
  };
  try {
    await h.send(call);
    await h.send(call);
    expect(h.sent.at(-1)).toMatchObject({ type: "lane.ttReply", callId: call.callId, error: { code: "conflict" } });
    for (let i = 1; i < 33; i += 1) await h.send({ ...call, callId: h.ports.ids.id("call") });
    expect(invoked).toBe(32);
    expect(h.sent.at(-1)).toMatchObject({
      type: "lane.ttReply",
      error: { code: "unavailable", message: "tt_inflight_limit" },
    });
  } finally {
    h.connection.close();
    release.resolve();
  }
});

test("tt deadline fences the hook and suppresses a late reply without closing the lane", async () => {
  const release = Promise.withResolvers<void>(),
    finished = Promise.withResolvers<void>();
  let current: (() => boolean) | undefined;
  const h = harness("helper", {
    lane: async (actor, frame) => {
      current = () => actor.connection.current();
      await release.promise;
      finished.resolve();
      return frame.type === "lane.tt" ? { type: "lane.ttReply", callId: frame.callId, ok: true, value: {} } : undefined;
    },
  });
  await h.hello();
  await h.send({
    type: "lane.tt",
    callId: h.ports.ids.id("call"),
    taskId: h.registration.taskId,
    attemptId: h.registration.attemptId,
    generation: 1,
    op: "ask",
    args: { question: "continue?", timeoutMs: 10 },
  });
  h.ports.time.advance(10);
  expect(current?.()).toBe(false);
  expect(h.sent.at(-1)).toMatchObject({ type: "lane.ttReply", error: { code: "timeout" } });
  expect(h.connection.closed).toBe(false);
  release.resolve();
  await finished.promise;
  h.connection.close();
  expect(h.sent.filter((f) => f.type === "lane.ttReply")).toHaveLength(1);
});
