import { expect, test } from "bun:test";

import { harness } from "./testing/harness.ts";

test.each(["report", "artifact.add"])("progress then %s then exited stays ordered beside an ask", async (op) => {
  const first = Promise.withResolvers<void>(),
    second = Promise.withResolvers<void>();
  const owner = Promise.withResolvers<void>(),
    askEntered = Promise.withResolvers<void>();
  const reachedExit = Promise.withResolvers<void>();
  const done = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const order: string[] = [];
  let firstId = "";
  const h = harness("helper", {
    safe: (frame) => {
      if (frame && typeof frame === "object" && "type" in frame && frame.type === "lane.exited") reachedExit.resolve();
      return true;
    },
    lane: async (_actor, frame) => {
      if (frame.type === "lane.tt") {
        if (frame.op === "ask") {
          askEntered.resolve();
          await owner.promise;
          return undefined;
        }
        const index = frame.callId === firstId ? 0 : 1;
        await (index === 0 ? first.promise : second.promise);
        order.push(index === 0 ? "progress" : op === "report" ? "ready" : "artifact.add");
        done[index]?.resolve();
        return { type: "lane.ttReply", callId: frame.callId, ok: true, value: {} };
      }
      if (frame.type === "lane.exited") {
        order.push("exited");
        done[2]?.resolve();
      }
      return undefined;
    },
  });
  await h.hello();
  firstId = h.ports.ids.id("call");
  const call = { type: "lane.tt", taskId: h.registration.taskId, attemptId: h.registration.attemptId, generation: 1 };
  const frames = [
    { ...call, callId: firstId, op: "report", args: { kind: "progress", summary: "first" } },
    { ...call, callId: h.ports.ids.id("call"), op: "ask", args: { question: "continue?" } },
    {
      ...call,
      callId: h.ports.ids.id("call"),
      op,
      args: op === "report" ? { kind: "ready", summary: "second" } : { path: "report.md" },
    },
    { type: "lane.exited", connEpoch: 1, code: 0, signal: null, at: h.ports.clock.now() },
  ];
  const read = h.connection.receive(Buffer.from(frames.map((frame) => JSON.stringify(frame) + "\n").join("")));
  try {
    await reachedExit.promise;
    await askEntered.promise;
    // Deliberately make the second operation ready before the first.
    second.resolve();
    await second.promise;
    first.resolve();
    await read;
    await Promise.all(done.map((item) => item.promise));
    expect(order).toEqual(["progress", op === "report" ? "ready" : "artifact.add", "exited"]);
  } finally {
    first.resolve();
    second.resolve();
    owner.resolve();
    await read;
    h.connection.close();
  }
});
