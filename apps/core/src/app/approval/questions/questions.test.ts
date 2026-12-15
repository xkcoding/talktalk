import { test, expect } from "bun:test";

import { isIdOf } from "@talktalk/protocol";

import type { EventOf } from "../../../adapters/contract.ts";
import { readCandidate } from "../../../attention/candidate-records.ts";
import { tid } from "../../../authz/testing/builders.ts";
import type { Store } from "../../../store/store.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { answer } from "../answer/handle.ts";
import { lost, type Connection } from "../delivery/failure.ts";
import { effects } from "../testing/actions.ts";
import { fixture, origin, opened, apply } from "../testing/fixture.ts";
import { ack, out, flight } from "../testing/journal.ts";
import { items } from "../testing/owner.ts";
import { resendQuestion } from "./answer.ts";
import { ttAsk, questionAsked } from "./intake.ts";
const event: EventOf<"question.asked"> = {
  ...opened(),
  type: "question.asked",
  questions: [{ id: "q1", text: "Use staging?", options: ["yes", "no"] }],
};
function reply(s: Store, index = 0) {
  const item = items(s)[index];
  if (!item) throw Error();
  return answer(s, s.ports.ids.id("cmd"), "owner", {
    attentionId: item.id,
    answer: { optionId: item.options[0]?.id ?? "yes" },
  });
}
function call(s: Store, n: number) {
  return apply(s, (ctx) =>
    ttAsk(ctx, origin, {
      type: "lane.tt",
      ...origin,
      callId: tid("call", n),
      op: "ask",
      args: { question: n === 1 ? "Use staging?" : " Use  staging? ", options: [{ id: "yes", label: "Yes" }] },
    }),
  );
}
async function send(s: Store) {
  const w = new OutboxWorker(s, { id: "worker" });
  await w.drain();
  await w.idle();
  expect(w.failures).toEqual([]);
}
test("INV-APPROVAL-001: tt asks share an item, reach both waiters and retain pickup", async () => {
  const replies: unknown[] = [];
  const h = await fixture(undefined, undefined, false, {
    async deliver(lane, callId, response) {
      replies.push({ lane, callId, response });
      return callId === tid("call", 1) ? "no_waiter" : "delivered";
    },
  });
  const s = h.store;
  await call(s, 1);
  await call(s, 2);
  expect(items(s)).toHaveLength(1);
  expect(s.snapshot(["tasks"]).rows[0]).toMatchObject({ state: "blocked", reason: "owner_input" });
  expect((await reply(s)).ok).toBe(true);
  await send(s);
  await send(s);
  expect(s.snapshot(["questions"]).rows).toMatchObject([{ state: "answered" }]);
  await call(s, 3);
  await send(s);
  expect(replies).toHaveLength(3);
  for (const n of [1, 2, 3])
    expect(replies).toContainEqual({
      lane: origin.laneId,
      callId: tid("call", n),
      response: { ok: true, value: { answer: { optionId: "yes" } } },
    });
  expect(items(s)).toMatchObject([{ state: "answered" }]);
  expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
  s.close();
});
test.each(["clear", "stale", "answered"])("INV-APPROVAL-002: Codex question %s", async (how) => {
  const h = await fixture(),
    s = h.store;
  await apply(s, (ctx) => questionAsked(ctx, event));
  if (how === "stale")
    await apply(s, () => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: origin.taskId,
          expectedVersion: 2,
          fields: { generation: 2 },
          decider: "owner",
        },
      ],
    }));
  if (how === "clear") await ack(s);
  expect((await reply(s)).ok).toBe(how === "answered");
  if (how === "answered") {
    const sent = await flight(s, effects(h)[0]);
    if (!sent.ok) throw Error();
    expect(sent.row.payload).toMatchObject({
      conditions: { questionState: "sending", requestKey: event.requestKey, attemptGeneration: 1 },
      answer: { answers: { q1: ["yes"] } },
    });
    await out(s, sent.row);
    await ack(s);
    expect(items(s)[0]?.displayState).toBe("answered");
  } else {
    expect(items(s)[0]).toMatchObject({ state: "superseded", reason: how === "clear" ? "cleared" : "task_ended" });
    expect(effects(h)).toHaveLength(0);
  }
  s.close();
});
test("INV-APPROVAL-003: disconnect requires owner question.resend on the original session", async () => {
  const h = await fixture(),
    s = h.store;
  await apply(s, (ctx) => questionAsked(ctx, event));
  await reply(s);
  await apply(s, (ctx) => lost(ctx, origin));
  expect(items(s)[0]?.displayState).toBe("delivery_failed");
  const id = items(s)[0]?.subject.id;
  if (!isIdOf("question", id)) throw Error();
  const key = event.requestKey;
  const live: Connection = () => ({
    identity: origin,
    snapshot: () => ({ state: "turn_active", openItems: [], openRequests: [key], inFlight: [] }),
    async respond() {
      throw Error();
    },
  });
  expect((await resendQuestion(s, h.ports.ids.id("cmd"), "agent", id, live)).ok).toBe(false);
  expect((await resendQuestion(s, h.ports.ids.id("cmd"), "owner", id, () => undefined)).ok).toBe(false);
  expect(effects(h)).toHaveLength(1);
  expect((await resendQuestion(s, h.ports.ids.id("cmd"), "owner", id, live)).ok).toBe(true);
  expect(items(s)[0]?.displayState).toBe("sending");
  s.close();
});

test("INV-APPROVAL-002: multiple Codex questions emit one response keyed by original IDs", async () => {
  const replies: unknown[] = [];
  const h = await fixture(() => ({
      identity: origin,
      snapshot() {
        throw Error();
      },
      async respond(response, context) {
        replies.push(response);
        return { ok: true, value: { delivery: "accepted_locally", outboxId: context.outboxId } };
      },
    })),
    s = h.store;
  await apply(s, (ctx) =>
    questionAsked(ctx, {
      ...event,
      questions: [...event.questions, { text: "Which region?", options: ["east", "west"], id: "q2" }],
    }),
  );
  expect(items(s)).toHaveLength(2);
  expect((await reply(s)).ok).toBe(true);
  expect(effects(h)).toHaveLength(0);
  expect((await reply(s, 1)).ok).toBe(true);
  await send(s);
  expect(replies).toEqual([{ kind: "answers", requestKey: event.requestKey, answers: { q1: ["yes"], q2: ["east"] } }]);
  const effect = effects(h)[0];
  if (!effect) throw Error();
  await out(s, effect);
  await ack(s);
  expect(items(s).map((i) => i.displayState)).toEqual(["answered", "answered"]);
  s.close();
});

test.each(["cleared", "answered", "delivery_failed", "sending"])(
  "INV-APPROVAL-001: fresh Codex question after %s needs a fresh owner choice",
  async (previous) => {
    const replies: unknown[] = [];
    const h = await fixture(() => ({
        identity: origin,
        snapshot() {
          throw Error();
        },
        async respond(response, ctx) {
          replies.push(response);
          return { ok: true, value: { delivery: "accepted_locally", outboxId: ctx.outboxId } };
        },
      })),
      s = h.store;
    try {
      await apply(s, (ctx) => questionAsked(ctx, event));
      if (previous === "cleared") await ack(s);
      else {
        expect((await reply(s)).ok).toBe(true);
        if (previous === "delivery_failed") await apply(s, (ctx) => lost(ctx, origin));
        if (previous === "answered") {
          await send(s);
          const row = effects(h)[0];
          if (!row) throw Error();
          await out(s, row);
          await ack(s);
        }
      }
      const again = { ...event, ...opened(42), type: "question.asked" as const, questions: event.questions };
      const before = effects(h).length;
      for (let i = 0; i < 2; i++) await apply(s, (ctx) => questionAsked(ctx, again));
      expect(effects(h).length - before).toBe(0);
      const open = items(s).filter((i) => i.state === "open");
      expect(open.map((i) => i.displayState)).toEqual(["pending"]);
      const card = open[0];
      if (!card) throw Error();
      expect(card.origin).toMatchObject({ requestKey: again.requestKey });
      expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("blocked");
      expect(
        (await answer(s, h.ports.ids.id("cmd"), "owner", { attentionId: card.id, answer: { optionId: "option1" } })).ok,
      ).toBe(true);
      await send(s);
      await send(s);
      expect(replies.at(-1)).toEqual({ kind: "answers", requestKey: again.requestKey, answers: { q1: ["no"] } });
      const sent = effects(h).at(-1);
      if (!sent) throw Error();
      await out(s, sent);
      await ack(s, 42);
      expect(items(s).find((i) => i.id === card.id)?.displayState).toBe("answered");
    } finally {
      s.close();
    }
  },
);
test.each(["delivered", "no_waiter"] as const)(
  "INV-APPROVAL-001: tt pickup after %s is consumed once",
  async (first) => {
    const { store: s } = await fixture(undefined, undefined, false, {
      async deliver(_lane, id) {
        return id === tid("call", 1) ? first : "delivered";
      },
    });
    try {
      await call(s, 1);
      await reply(s);
      await send(s);
      if (first === "no_waiter") {
        await call(s, 2);
        await send(s);
      }
      await call(s, 3);
      expect(items(s).filter((i) => i.state === "open")).toHaveLength(1);
    } finally {
      s.close();
    }
  },
);

test("INV-APPROVAL-001: concurrent failures for repeated questions preserve both routes and one open card", async () => {
  const h = await fixture(),
    s = h.store;
  try {
    for (const id of [41, 42]) {
      await apply(s, (ctx) =>
        questionAsked(ctx, { ...opened(id), type: "question.asked", questions: event.questions }),
      );
      const card = items(s).find((i) => i.state === "open");
      if (!card) throw Error("missing pending question");
      expect(
        (await answer(s, h.ports.ids.id("cmd"), "owner", { attentionId: card.id, answer: { optionId: "option0" } })).ok,
      ).toBe(true);
    }
    await apply(s, (ctx) => lost(ctx, origin));
    expect(items(s).map((i) => i.displayState)).toEqual(["delivery_failed", "delivery_failed"]);
    expect(items(s).filter((i) => i.state === "open")).toHaveLength(1);
    await ack(s, 41);
    await ack(s, 42);
    expect(items(s).map((i) => i.displayState)).toEqual(["superseded", "superseded"]);
    expect(s.snapshot(["tasks"]).rows[0]?.state).toBe("running");
  } finally {
    s.close();
  }
});

test.each([
  ["outcome_unknown", "code:relay.tt_unknown", "outcome_unknown"],
  ["no_lane_host", "code:relay.tt_failed", null],
] as const)(
  "INV-OUTBOX-002 tt delivery %s fails once without automatic redelivery",
  async (delivery, decider, expectedResult) => {
    const calls: string[] = [];
    const h = await fixture(undefined, undefined, false, {
      async deliver(_lane, callId) {
        calls.push(callId);
        return delivery;
      },
    });
    const s = h.store;
    try {
      await call(s, 1);
      const id = items(s)[0]!.subject.id;
      expect((await reply(s)).ok).toBe(true);
      await send(s);
      await send(s);
      expect(calls).toEqual([tid("call", 1)]);
      const rows = effects(h).map(({ type, status, result, attempts }) => ({ type, status, result, attempts }));
      expect({ rows, decider: s.auditTrail("question", id).at(-1)?.decider }).toEqual({
        rows: [{ type: "relay.tt", status: "failed", result: expectedResult, attempts: 1 }],
        decider,
      });
      expect(s.snapshot(["questions"]).rows).toMatchObject([
        { id, state: "delivery_failed", reason: "agent_disconnected" },
      ]);
      const pending = s
        .snapshot(["notification_candidates"])
        .records.map(readCandidate)
        .filter((c) => c.status === "pending");
      expect(pending).toMatchObject([{ entity: "question", id, state: "delivery_failed" }]);
    } finally {
      s.close();
    }
  },
);
