// tt.sock bounds on the unsandboxed lane host (design D10).
import { afterAll, describe, expect, test } from "bun:test";

import { isPlainObject } from "@talktalk/protocol";

import { drive } from "../../kernel/fakes.ts";
import { LANE_A, range } from "../testing/support.ts";
import { CALL, callId, removeTtRoots, rigWithTt, send, ttCall } from "../testing/tt.ts";

afterAll(removeTtRoots);

describe("tt.sock bounds on the unsandboxed lane host", () => {
  test("at most 64 calls wait unanswered; the next one is answered unavailable and not forwarded", async () => {
    const forwarded: { at?: { n: number; resolve: () => void } } = {};
    const until = (n: number) => new Promise<void>((resolve) => (forwarded.at = { n, resolve }));
    const { socketPath, calls, sendEach } = await rigWithTt(() => {
      if (forwarded.at !== undefined && calls.length >= forwarded.at.n) forwarded.at.resolve();
      return "deferred";
    });
    const sixtyFour = until(64);
    await sendEach([
      ...range(1, 48).map((n) => ttCall("ask", { question: `q${n}` }, { callId: callId(n) })),
      ...range(49, 64).map((n) => ttCall("report", { kind: "progress", summary: `r${n}` }, { callId: callId(n) })),
    ]);
    await sixtyFour;
    const next = send(
      socketPath,
      ttCall("report", { kind: "progress", summary: "one too many" }, { callId: callId(65) }),
    );
    const outcome = await Promise.race([next, until(65).then(() => "forwarded" as const)]);
    expect(outcome).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(calls).toHaveLength(64);
  });

  test("asks cannot starve reports: past 48 waiting asks an ask is refused while a report still goes through", async () => {
    const forwarded: { at?: { n: number; resolve: () => void } } = {};
    const until = (n: number) => new Promise<void>((resolve) => (forwarded.at = { n, resolve }));
    const { socketPath, calls, sendEach } = await rigWithTt((call) => {
      if (forwarded.at !== undefined && calls.length >= forwarded.at.n) forwarded.at.resolve();
      return call.op === "ask" ? "deferred" : { ok: true, value: { applied: true } };
    });
    const asks = until(48);
    await sendEach(range(1, 48).map((n) => ttCall("ask", { question: `q${n}` }, { callId: callId(n) })));
    await asks;
    const extra = send(socketPath, ttCall("ask", { question: "one more" }, { callId: callId(49) }));
    expect(await Promise.race([extra, until(49).then(() => "forwarded" as const)])).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    const report = await send(
      socketPath,
      ttCall("report", { kind: "progress", summary: "still heard" }, { callId: callId(50) }),
    );
    expect(report).toMatchObject({ ok: true, value: { applied: true } });
  });

  test("asks cannot hold the connections reports need: 16 ask ids x 8 waiters still let a report through", async () => {
    const { socketPath } = await rigWithTt((call) =>
      call.op === "ask" ? "deferred" : { ok: true, value: { applied: true } },
    );
    const asks = Array.from({ length: 128 }, (_, n) =>
      send(socketPath, ttCall("ask", { question: `q${n % 16}` }, { callId: callId(1 + (n % 16)) })),
    );
    // At most 64 connections may wait on asks: the other 64 are answered and closed.
    let closed = 0;
    await new Promise<void>((resolve) => {
      for (const ask of asks)
        void ask.then((reply) => {
          closed += 1;
          if (closed === 64) resolve();
          return reply;
        });
    });
    const report = await send(
      socketPath,
      ttCall("report", { kind: "progress", summary: "heard" }, { callId: callId(99) }),
    );
    expect(report).toMatchObject({ ok: true, value: { applied: true } });
  }, 5_000);

  test("a repeat is judged by the stored call: report-shaped repeats of ask ids are refused, a fresh report succeeds", async () => {
    const { socketPath, sendEach } = await rigWithTt((call) =>
      call.op === "ask" ? "deferred" : { ok: true, value: { applied: true } },
    );
    await sendEach(range(1, 16).map((n) => ttCall("ask", { question: `q${n}` }, { callId: callId(n) })));
    const replies: (Record<string, unknown> | "connect_failed")[] = [];
    for (const n of range(1, 16)) {
      const repeat = ttCall("report", { kind: "progress", summary: "same id" }, { callId: callId(n) });
      replies.push(...(await Promise.all(range(1, 7).map(() => send(socketPath, repeat)))));
    }
    expect(replies.filter((reply) => reply !== "connect_failed")).toContainEqual(
      expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "conflict" }) }),
    );
    const report = await send(
      socketPath,
      ttCall("report", { kind: "progress", summary: "fresh" }, { callId: callId(99) }),
    );
    expect(report).toMatchObject({ ok: true, value: { applied: true } });
  }, 5_000);

  test("one call id holds at most 8 waiting connections; further duplicates are answered unavailable", async () => {
    const { rig, socketPath, calls } = await rigWithTt(() => "deferred");
    const replies = Array.from({ length: 20 }, () => send(socketPath, ttCall("ask", { question: "same" })));
    const settled: Record<string, unknown>[] = [];
    const twelve = new Promise<void>((resolve) => {
      for (const reply of replies)
        void reply.then((value) => {
          if (value !== "connect_failed") settled.push(value);
          if (settled.length === 12) resolve();
          return value;
        });
    });
    await twelve;
    expect(settled.every((reply) => isPlainObject(reply["error"]) && reply["error"]["code"] === "unavailable")).toBe(
      true,
    );
    expect(await rig.endpoint.deliver(LANE_A, CALL, { ok: true, value: { answer: { text: "yes" } } })).toBe(
      "delivered",
    );
    const all = await Promise.all(replies);
    expect(all.filter((reply) => reply !== "connect_failed" && reply["ok"] === true)).toHaveLength(8);
    expect(calls).toHaveLength(1);
  }, 5_000);

  test("idle connections cannot take the report slots: after 128 idle connects a report still succeeds", async () => {
    const { socketPath } = await rigWithTt();
    // Each idle connection resolves when the client sees it open, or as soon as the server closes it.
    const idle: { end(): void }[] = [];
    let refused = 0;
    for (let n = 0; n < 128; n += 1)
      await new Promise<void>((resolve) => {
        void Bun.connect({
          unix: socketPath,
          socket: {
            open: (socket) => (idle.push(socket), resolve()),
            data: () => undefined,
            close: () => ((refused += 1), resolve()),
          },
        });
      });
    const report = await send(
      socketPath,
      ttCall("report", { kind: "progress", summary: "heard" }, { callId: callId(7) }),
    );
    expect(report).toMatchObject({ ok: true, value: { applied: true } });
    expect(refused).toBeGreaterThan(0); // beyond the pre-call cap idle connections are closed at once
    for (const socket of idle) socket.end();
  }, 5_000);

  test("a call left unanswered past its bound is answered unavailable and forgotten", async () => {
    const seen: { resolve?: () => void } = {};
    const forwarded = new Promise<void>((resolve) => (seen.resolve = resolve));
    const { rig, socketPath, calls } = await rigWithTt(() => (seen.resolve?.(), "deferred"));
    const pending = send(socketPath, ttCall("report", { kind: "progress", summary: "x" }));
    await forwarded; // the call is waiting before fake time moves
    const reply = await drive(rig.ports.time, pending);
    expect(reply).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(calls).toHaveLength(1);
  });

  test("a connection carries one call: a second call on it closes the connection unforwarded", async () => {
    const { rig, socketPath, calls } = await rigWithTt();
    const two = [
      ttCall("report", { kind: "progress", summary: "a" }),
      ttCall("report", { kind: "progress", summary: "b" }, { callId: callId(2) }),
    ];
    await new Promise<void>((resolve) => {
      void Bun.connect({
        unix: socketPath,
        socket: {
          open: (socket) => void socket.write(two.map((frame) => `${JSON.stringify(frame)}\n`).join("")),
          data: () => undefined,
          close: () => resolve(),
        },
      });
    });
    await rig.endpoint.probe(LANE_A, 1_000); // frames are handled in order: both calls came first
    expect(calls.map((call) => call.callId)).toEqual([CALL]);
  });
});
