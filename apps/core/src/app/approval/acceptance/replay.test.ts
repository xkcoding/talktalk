import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { encodeRequestKey } from "@talktalk/protocol";

import { loadFixture } from "../../../../../../packages/testkit/src/agents/replay.ts";
import { ITEM_KIND } from "../../../attention/records.ts";
import { fakeStore } from "../../../store/testing/fixture.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { observe } from "../ack/journal.ts";
import { answer } from "../answer/handle.ts";
import { receive } from "../decide/route.ts";
import { questionAsked } from "../questions/intake.ts";
import { REQUEST } from "../requests/intake.ts";
import { env } from "../testing/actions.ts";
import { apply, setupRelay, fixture, origin } from "../testing/fixture.ts";
import { choose, items, network } from "../testing/owner.ts";
import { lane } from "./codex.ts";

const dir = import.meta.dir + "/fixtures/";
const replay = loadFixture(dir + "codex-u2-0.177.3.ndjson");
const count = (values: unknown[]) =>
  Object.fromEntries([...new Set(values)].map((v) => [String(v), values.filter((x) => x === v).length]));

test("INV-APPROVAL-001 INV-APPROVAL-002 INV-APPROVAL-005: U2 baseline decision replay across 16 lanes", async () => {
  const { expected, records } = replay;
  const questions = expected.filter((r) => r["kind"] === "question"),
    grants = expected.filter((r) => r["kind"] === "approval");
  const scenarios = new Map(expected.map((r) => [r["scenario"], r]));
  expect(scenarios.size).toBe(31);
  expect(count([...scenarios.values()].map((r) => r["actionClass"]))).toEqual({
    "keychain-or-credentials": 6,
    other: 11,
    "real-network-or-live-service": 3,
    "scope-or-design-gap": 5,
    "send-message": 2,
    "ui-or-manual-check": 4,
  });
  expect(count(grants.map((r) => r["actionClass"]))).toEqual({
    "keychain-or-credentials": 5,
    other: 1,
    "real-network-or-live-service": 2,
    "scope-or-design-gap": 1,
    "send-message": 1,
    "ui-or-manual-check": 1,
  });
  expect(new Set(questions.map((r) => r["lane"])).size).toBe(16);
  expect(new Set(grants.map((r) => r["lane"])).size).toBe(6);
  expect(
    grants.filter((g) =>
      questions.some(
        (q) => q["scenario"] === g["scenario"] && q["lane"] === g["lane"] && q["actionClass"] === g["actionClass"],
      ),
    ),
  ).toHaveLength(7);
  const lanes = new Map<number, Awaited<ReturnType<typeof lane>>>();
  const { store: s } = fakeStore(22, {
    volatile: true,
    fixture: setupRelay((o) => [...lanes.values()].find((l) => l.identity.laneId === o.laneId)?.session),
  });
  const worker = new OutboxWorker(s, { id: "replay" });
  const review: string[] = [];
  let index = 0,
    manual = 0,
    complete = 0,
    misroutes = 0,
    acknowledged = 0,
    visibleFailures = 0,
    duplicates = 0,
    delayed = 0;
  function next(direction = "agent-to-client") {
    const frame = records[index++];
    if (!frame || frame.direction !== direction || frame.connEpoch !== 1)
      throw Error("unexpected transcript at " + index);
    return frame;
  }
  try {
    for (const row of expected) {
      const n = Number(row["lane"]),
        id = Number(row["id"]),
        isQuestion = row["kind"] === "question",
        action = String(row["action"]);
      const l = lanes.get(n) ?? (await lane(s, n));
      lanes.set(n, l);
      const { laneId, connEpoch } = l.identity,
        key = encodeRequestKey(laneId, connEpoch, id);
      if (!isQuestion) {
        const start = next();
        await l.read(start.frame, start.ordinal);
      }
      const request = next(),
        events = await l.read(request.frame, request.ordinal);
      const event = events.find((e) => e.type === "question.asked" || e.type === "request.opened");
      if (!event || event.requestKey !== key) throw Error("no matching decision at " + id);
      const before = items(s).length;
      const intake = () =>
        apply(s, (ctx) =>
          event.type === "question.asked" ? questionAsked(ctx, event) : receive(ctx, event, env, l.book.lookup(key)),
        );
      await intake();
      await intake();
      const cards = items(s),
        card = cards.find((i) => "requestKey" in i.origin && i.origin.requestKey === key);
      if (!card) throw Error("missing owner item at " + id);
      duplicates += cards.length - before - 1;
      const first = s.auditTrail(REQUEST, key)[0],
        created = s.auditTrail(ITEM_KIND, card.id)[0];
      if (!first?.commandId || first.commandId !== created?.commandId) delayed++;
      const { agent, lane: shown, changeId, text } = card.context;
      const exact = isQuestion
        ? text === action
        : (text.includes(JSON.stringify(action.split(" "))) || text.includes(action)) && text.includes(env.worktree);
      if (agent === "Codex" && shown === laneId && changeId === l.changeId && exact) complete++;
      review.push([row["scenario"], row["actionClass"], row["kind"], agent, shown, changeId, text].join(" | "));
      const result = await answer(s, s.ports.ids.id("cmd"), "owner", {
        attentionId: card.id,
        answer: isQuestion ? { optionId: "option0" } : { decision: "allow_once" },
      });
      if (!result.ok) throw Error(JSON.stringify(result.error));
      const outbound = next("client-to-agent");
      await worker.drain();
      await worker.idle();
      expect(worker.failures).toEqual([]);
      const effect = l.book.lookup(key)?.effect;
      if (!effect || s.outbox.row(effect.outboxId)?.type !== "relay.answer") manual++;
      if (l.writes.length !== 1 || !Bun.deepEquals(l.writes.shift(), outbound.frame)) misroutes++;
      await l.journal(key);
      const resolved = next();
      for (const ack of await l.read(resolved.frame, resolved.ordinal)) {
        if (ack.type === "request.resolved") await apply(s, (ctx) => observe(ctx, ack));
      }
      const state = s.snapshot(["questions", "approvals"]).rows.find((r) => r.id === card.subject.id)?.state;
      if (state === (isQuestion ? "answered" : "allowed_once")) acknowledged++;
      if (state === "delivery_failed" && items(s).some((i) => i.id === card.id && i.displayState === "delivery_failed"))
        visibleFailures++;
    }
    expect(index).toBe(records.length);
    const metrics = {
      "relays.answeredLaneQuestions": questions.length,
      "authorizations.grants": grants.length,
      "manual (relays.decisionRelays 42)": manual,
      duplicates,
      acknowledged,
      visibleFailures,
      misroutes,
      complete,
      "eventsToNotice above zero (median 2, p90 6)": delayed,
    };
    console.log("U2", metrics);
    expect(metrics).toEqual({
      "relays.answeredLaneQuestions": 27,
      "authorizations.grants": 11,
      "manual (relays.decisionRelays 42)": 0,
      duplicates: 0,
      acknowledged: 38,
      visibleFailures: 0,
      misroutes: 0,
      complete: 38,
      "eventsToNotice above zero (median 2, p90 6)": 0,
    });
    expect(readFileSync(dir + "REVIEW.md", "utf8")).toContain(review.join("\n"));
  } finally {
    s.close();
  }
});

test("INV-APPROVAL-004: U2 Allow for task suppresses seven matching follow-up requests", async () => {
  const { store: s } = await fixture(undefined, undefined, true);
  try {
    await network(s);
    expect((await choose(s, "allow_for_task")).ok).toBe(true);
    for (let i = 42; i < 49; i++) {
      await network(s, i);
      const key = encodeRequestKey(origin.laneId, 1, i);
      expect(s.auditTrail("authz_decision", key)[0]).toMatchObject({
        to: "allow",
        decider: expect.stringMatching(/^grant:/),
      });
    }
    const repeats = items(s).length - 1;
    console.log("U2 repeat items after Allow for task (repeatedQuestions.repeatAsksWithinSameLane 7)", repeats);
    expect(repeats).toBe(0);
  } finally {
    s.close();
  }
});
