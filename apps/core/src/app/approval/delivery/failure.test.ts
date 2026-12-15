import { test, expect } from "bun:test";

import { isIdOf } from "@talktalk/protocol";

import { refuse, type RequestAnswer } from "../../../adapters/contract.ts";
import { readCandidate } from "../../../attention/candidate-records.ts";
import { startStore } from "../../../store/recovery.ts";
import type { Store } from "../../../store/store.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { answer } from "../answer/handle.ts";
import { questionAsked } from "../questions/intake.ts";
import { ask, effects } from "../testing/actions.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { choose, items } from "../testing/owner.ts";
import { lost, resend, type Connection } from "./failure.ts";
import { registerRecovery } from "./recover.ts";
test.each(["write", "disconnect"])(
  "INV-APPROVAL-003: %s fails visibly and only the owner can resend on the original connection",
  async (how) => {
    const h = await fixture(),
      s = h.store;
    await ask(s);
    await choose(s);
    const worker = new OutboxWorker(s, { id: "worker" });
    if (how === "disconnect") await apply(s, (ctx) => lost(ctx, origin));
    await worker.drain();
    await worker.idle();
    expect(items(s)).toMatchObject([{ displayState: "delivery_failed", state: "open" }]);
    expect(
      s
        .snapshot(["notification_candidates"])
        .records.map(readCandidate)
        .filter((c) => c.status === "pending"),
    ).toMatchObject([{ state: "delivery_failed" }]);
    const id = items(s)[0]?.subject.id;
    if (!isIdOf("approval", id)) throw Error();
    const requestKey = opened().requestKey;
    const live: Connection = () => ({
      identity: origin,
      snapshot: () => ({ state: "turn_active", openItems: [], openRequests: [requestKey], inFlight: [] }),
      async respond() {
        throw Error();
      },
    });
    expect((await resend(s, h.ports.ids.id("cmd"), "lane", id, live)).ok).toBe(false);
    expect(await resend(s, h.ports.ids.id("cmd"), "owner", id, () => undefined)).toMatchObject({
      ok: false,
      error: { code: "stale_origin" },
    });
    expect(effects(h)).toHaveLength(1);
    expect((await resend(s, h.ports.ids.id("cmd"), "owner", id, live)).ok).toBe(true);
    expect(items(s)).toMatchObject([{ displayState: "sending" }]);
    expect(effects(h)).toHaveLength(2);
    s.close();
  },
);

async function refusedAnswer(first = refuse("transport_lost", "response_write_unknown"), loseDuringWrite = false) {
  const calls: RequestAnswer[] = [];
  const connection: Connection = () => ({
    identity: origin,
    snapshot: () => ({ state: "turn_active", openItems: [], openRequests: [opened().requestKey], inFlight: [] }),
    async respond(response) {
      calls.push(response);
      if (loseDuringWrite) await apply(h.store, (ctx) => lost(ctx, origin));
      return calls.length === 1 ? first : refuse("invalid_origin", "request_not_open");
    },
  });
  const h = await fixture(connection);
  return { ...h, calls, connection };
}

async function drain(store: Store) {
  const worker = new OutboxWorker(store, { id: "worker" });
  await worker.drain();
  await worker.idle();
  expect(worker.failures).toEqual([]);
}

async function allow(store: Store) {
  await ask(store);
  expect((await choose(store, "allow_once")).ok).toBe(true);
  const id = items(store)[0]?.subject.id;
  if (!isIdOf("approval", id)) throw Error("missing approval");
  return id;
}

function deliveryFailure(store: Store, entity: "approval" | "question", id: string) {
  const pending = store
    .snapshot(["notification_candidates"])
    .records.map(readCandidate)
    .filter((c) => c.status === "pending");
  expect(pending).toMatchObject([{ entity, id, state: "delivery_failed" }]);
  expect(store.snapshot([entity === "approval" ? "approvals" : "questions"]).rows).toMatchObject([
    { id, state: "delivery_failed", reason: "agent_disconnected" },
  ]);
  const failures = store.auditTrail(entity, id).filter((row) => row.to === "delivery_failed");
  expect(failures).toHaveLength(1);
  return failures[0]?.decider;
}

const unknownAnswer = { type: "relay.answer", status: "unknown", reason: "ambiguous", attempts: 1 };

function outcomes(h: Parameters<typeof effects>[0]) {
  return effects(h).map(({ type, status, reason, attempts, result }) => ({ type, status, reason, attempts, result }));
}

test("INV-OUTBOX-002 owner answer lost with its lane host stays unknown across drains and recovery", async () => {
  const h = await refusedAnswer();
  let store = h.store;
  try {
    const id = await allow(store);
    const check = () => {
      const rows = outcomes({ store, path: h.path });
      expect(rows).toHaveLength(1);
      expect({ row: rows[0], decider: deliveryFailure(store, "approval", id) }).toMatchObject({
        row: unknownAnswer,
        decider: "code:relay.unknown",
      });
      expect(h.calls).toEqual([{ kind: "decision", requestKey: opened().requestKey, decision: "accept" }]);
    };
    await drain(store);
    check();
    await drain(store);
    check();
    store.close();
    registerRecovery(h.registry, () => h.ports.ids.id("cmd"));
    store = await startStore(h);
    await drain(store);
    check();
  } finally {
    store.close();
  }
});

test.each(["before", "during", "after"])("INV-OUTBOX-002 lane lost %s drain notifies once", async (when) => {
  const h = await refusedAnswer(undefined, when === "during");
  const s = h.store;
  try {
    const id = await allow(s);
    if (when === "before") await apply(s, (ctx) => lost(ctx, origin));
    await drain(s);
    if (when === "after") await apply(s, (ctx) => lost(ctx, origin));
    expect(deliveryFailure(s, "approval", id)).toBe(
      when === "after" ? "code:relay.unknown" : "code:relay.disconnected",
    );
    // Before claim the send gate already sees delivery_failed. During respond the effect is in flight.
    expect(h.calls).toHaveLength(when === "before" ? 0 : 1);
    if (when !== "before") expect(outcomes(h)).toMatchObject([unknownAnswer]);
  } finally {
    s.close();
  }
});

test("INV-OUTBOX-002 owner resend is refused when request 41 is listed open but held as sent", async () => {
  const h = await refusedAnswer();
  const s = h.store;
  try {
    const id = await allow(s);
    await drain(s);
    expect(outcomes(h)).toMatchObject([unknownAnswer]);
    expect((await resend(s, h.ports.ids.id("cmd"), "owner", id, h.connection)).ok).toBe(true);
    expect(items(s)).toMatchObject([{ displayState: "sending" }]);
    await drain(s);
    expect(h.calls.map((c) => c.requestKey)).toEqual([opened().requestKey, opened().requestKey]);
    expect(outcomes(h)).toMatchObject([unknownAnswer, { status: "failed", result: "response_refused", attempts: 1 }]);
    expect(items(s)).toMatchObject([{ displayState: "delivery_failed" }]);
  } finally {
    s.close();
  }
});

test("INV-OUTBOX-002 automatic accept with unknown outcome offers no task grant", async () => {
  const h = await refusedAnswer();
  try {
    await ask(h.store, "pwd");
    expect(items(h.store)).toHaveLength(0);
    await drain(h.store);
    expect(h.calls).toMatchObject([{ decision: "accept", requestKey: opened().requestKey }]);
    expect(outcomes(h)).toMatchObject([unknownAnswer]);
    expect(items(h.store).map((i) => i.options.map((o) => o.id))).toEqual([["allow_once", "deny"]]);
  } finally {
    h.store.close();
  }
});

test("INV-OUTBOX-002 unknown Codex question answer fails delivery once", async () => {
  const h = await refusedAnswer();
  const s = h.store;
  try {
    await apply(s, (ctx) =>
      questionAsked(ctx, {
        ...opened(),
        type: "question.asked",
        questions: [{ id: "q", text: "Use staging?", options: ["yes", "no"] }],
      }),
    );
    const card = items(s)[0]!;
    expect(
      (await answer(s, h.ports.ids.id("cmd"), "owner", { attentionId: card.id, answer: { optionId: "option0" } })).ok,
    ).toBe(true);
    await drain(s);
    expect(h.calls).toMatchObject([{ kind: "answers", requestKey: opened().requestKey }]);
    expect(deliveryFailure(s, "question", card.subject.id)).toBe("code:relay.unknown");
    expect(outcomes(h)).toMatchObject([unknownAnswer]);
  } finally {
    s.close();
  }
});

test.each([
  ["invalid_origin", "host_response_refused"],
  ["transport_lost", "connection_closed"],
  ["invalid_origin", "response_write_unknown"],
] as const)("INV-APPROVAL-003 %s / %s keeps explicit owner resend", async (code, reason) => {
  const h = await refusedAnswer(refuse(code, reason));
  const s = h.store;
  try {
    const id = await allow(s);
    await drain(s);
    expect(h.calls).toHaveLength(1);
    expect(outcomes(h)).toMatchObject([{ type: "relay.answer", status: "failed", result: "response_refused" }]);
    expect(deliveryFailure(s, "approval", id)).toBe("code:relay.write_failed");
    expect((await resend(s, h.ports.ids.id("cmd"), "owner", id, h.connection)).ok).toBe(true);
    expect(items(s)).toMatchObject([{ displayState: "sending" }]);
    expect(outcomes(h)).toMatchObject([{ status: "failed" }, { type: "relay.answer", status: "pending", attempts: 0 }]);
  } finally {
    s.close();
  }
});
