import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import { HEARTBEAT } from "../src/index.ts";
import { flush } from "./support/fakes.ts";
import { AT, CORE_FRAMES, id } from "./support/fixtures.ts";
import { harness } from "./support/harness.ts";

const TASK = id("task");
const receipt = (commandId: unknown, duplicate = false) => ({ commandId, seq: 50, at: AT, duplicate });

test("a command is answered by its result", async () => {
  const { port, client, connect } = harness();
  await connect();
  const result = client.send("task.retry", { taskId: TASK });
  const frame = port.sent.at(-1);
  expect(frame).toMatchObject({ type: "command", name: "task.retry", args: { taskId: TASK } });
  port.deliver({
    type: "result",
    commandId: frame?.["commandId"],
    ok: true,
    receipt: receipt(frame?.["commandId"], true),
    value: { attemptId: id("attempt"), generation: 2 },
  });
  expect(await result).toEqual({ ok: true, value: { attemptId: id("attempt"), generation: 2 }, duplicate: true });
});

test("a failed result surfaces the error; an unknown code becomes internal", async () => {
  const { port, client, connect } = harness();
  await connect();
  const result = client.send("task.cancel", { taskId: TASK });
  const commandId = port.sent.at(-1)?.["commandId"];
  port.deliver({ type: "result", commandId, ok: false, error: { code: "brand_new", message: "m", retryable: true } });
  expect(await result).toEqual({
    ok: false,
    error: { code: "internal", message: "m", retryable: false, details: { originalCode: "brand_new" } },
  });
});

type Action = "send" | "drop" | "reconnect" | "answer";

describe("INV-PROTOCOL-007 one send maps to one commandId", () => {
  test("sends interleaved with drops and reconnects: every resend reuses its commandId", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom<Action>("send", "drop", "reconnect", "answer"), { maxLength: 40 }),
        async (actions) => {
          const { port, scheduler, client, connect } = harness();
          await connect();
          let sends = 0;
          const settled: Promise<unknown>[] = [];
          for (const action of actions) {
            if (action === "send") {
              sends += 1;
              settled.push(client.send("task.sendBack", { taskId: TASK, note: `n${sends}` }));
            } else if (action === "drop" && port.connected) {
              port.drop();
            } else if (action === "reconnect" && !port.connected) {
              scheduler.advance(scheduler.pending()[0] ?? 0);
              await connect();
            } else if (action === "answer" && port.connected) {
              const open = port.sent.findLast((frame) => frame["type"] === "command");
              if (open !== undefined) {
                port.deliver({
                  type: "result",
                  commandId: open["commandId"],
                  ok: true,
                  receipt: receipt(open["commandId"]),
                  value: {},
                });
              }
            }
          }
          if (!port.connected) {
            scheduler.advance(scheduler.pending()[0] ?? 0);
            await connect();
          }
          const commands = port.sent.filter((frame) => frame["type"] === "command");
          const byId = new Map<unknown, string>();
          for (const frame of commands) {
            const body = JSON.stringify([frame["name"], frame["args"]]);
            expect(byId.get(frame["commandId"]) ?? body).toBe(body);
            byId.set(frame["commandId"], body);
          }
          const notes = new Set(commands.map((frame) => JSON.stringify(frame["args"])));
          expect(byId.size).toBe(notes.size);
          expect(byId.size).toBe(sends);
          expect(settled).toHaveLength(sends);
        },
      ),
      { seed: 9, numRuns: 150 },
    );
  });

  test("a command sent before the connection is up goes out once on connect, with one id", async () => {
    const { port, client, connect } = harness();
    void client.send("task.cancel", { taskId: TASK });
    await connect();
    const commands = port.sent.filter((frame) => frame["type"] === "command");
    expect(commands).toHaveLength(1);
    port.drop();
  });
});

test("no polling: an idle connected client sends only ping over 100 ticks of 10 s", async () => {
  const { port, scheduler, client, connect } = harness();
  client.subscribe(["tasks", "attention"]);
  await connect();
  port.onSend = (frame) => {
    if (frame["type"] === "ping") port.deliver({ type: "pong", nonce: frame["nonce"] });
  };
  const before = port.sent.length;
  for (let tick = 0; tick < 100; tick += 1) scheduler.advance(HEARTBEAT.idleMs);
  await flush();
  const frames = port.types(before);
  expect(frames.length).toBe(100);
  expect(new Set(frames)).toEqual(new Set(["ping"]));
  expect(port.closes).toBe(0);
  expect(CORE_FRAMES.pong.type).toBe("pong");
});
