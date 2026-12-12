import { expect, test } from "bun:test";

import { s, type AttentionId } from "@talktalk/protocol";

import baseline from "../../../../scripts/baseline/out/baseline.json";
import type { Change, JsonObject } from "../store/types.ts";
import { OutboxWorker } from "../store/worker.ts";
import { answerAttention } from "./answer.ts";
import { NotificationWorker } from "./candidate.ts";
import { FakeNotificationPoster } from "./poster.ts";
import { ITEM_KIND, readItem } from "./records.ts";
import { move, observedFixture, originFields } from "./testing/observed.ts";
import { fakePermission } from "./testing/permission.ts";
import { fakeResolver } from "./testing/resolver.ts";
import { u2Transcripts } from "./testing/u2-corpus.ts";

// SYNTHETIC fake-agent transcripts derived from committed aggregates only, per owner 2026-12-11.
// This is NOT a replay of historical messages. The corpus reads baseline.json only; no private data.
test("synthetic U2 corpus preserves 27 cases, repository categories and aggregate notice-delay statistics", () => {
  expect(u2Transcripts).toHaveLength(27);
  const byRepo = Object.fromEntries(
    Object.entries(Object.groupBy(u2Transcripts, (t) => t.repo)).map(([key, rows]) => [key, rows?.length]),
  );
  expect(byRepo).toEqual(baseline.evalInventory.U2.byRepo);
  expect(new Set(u2Transcripts.map((t) => t.lane)).size).toBe(baseline.relays.lanesWithAQuestion);
  expect(u2Transcripts.filter((t) => t.entity === "approval")).toHaveLength(
    baseline.authorizations.bySource.laneQuestion,
  );
  expect(
    Object.fromEntries(
      Object.entries(Object.groupBy(u2Transcripts, (t) => t.actionClass)).map(([key, rows]) => [key, rows?.length]),
    ),
  ).toEqual({
    "keychain-or-credentials": 5,
    other: 10,
    "real-network-or-live-service": 3,
    "scope-or-design-gap": 4,
    "send-message": 2,
    "ui-or-manual-check": 3,
  });
  const delays = u2Transcripts
    .flatMap((t) => (t.baselineEventsToNotice === null ? [] : [t.baselineEventsToNotice]))
    .toSorted((a, b) => a - b);
  expect({
    answeredLaneQuestions: u2Transcripts.length,
    measured: delays.length,
    unmapped: u2Transcripts.length - delays.length,
    median: delays[Math.ceil(delays.length * 0.5) - 1],
    p90: delays[Math.ceil(delays.length * 0.9) - 1],
    max: delays.at(-1),
    zeroEvents: delays.filter((n) => n === 0).length,
  }).toEqual(baseline.eventsToNotice);
});

test.each(["current", "stale_before_answer", "stale_before_send"] as const)(
  "INV-ATTN-002 INV-ATTN-003 INV-ATTN-004: synthetic U2 27/27 atomic and contextual, 0 duplicates/stale deliveries (%s)",
  async (mode) => {
    const fixture = observedFixture(),
      store = fixture.open();
    let opened = 0,
      contextual = 0,
      duplicateItems = 0,
      staleDeliveries = 0,
      delivered = 0,
      duplicateCandidates = 0,
      duplicatePosts = 0;
    const eventsToNotice: number[] = [];
    const expected = s.object({ generation: s.int({ min: 1 }), requestKey: s.string({ max: 512 }) });
    fixture.registry.registerPrecondition("fake.current", (ctx, ref, wanted) => {
      const parsed = expected.decode(wanted),
        row = ctx.get("question", ref) ?? ctx.get("approval", ref);
      return parsed.ok &&
        row?.state === "sending" &&
        row.fields["generation"] === parsed.value.generation &&
        row.fields["requestKey"] === parsed.value.requestKey
        ? { ok: true }
        : { ok: false, detail: "synthetic origin changed" };
    });
    fixture.registry.registerEffect({ type: "fake.answer", class: "once", deadlineMs: 1000 });
    fixture.registry.registerExecutor("fake.answer", async (effect) => {
      const parsed = s.object({ itemId: s.string({ max: 128 }) }).decode(effect.payload);
      if (!parsed.ok) throw new Error("invalid synthetic answer payload");
      const item = store
        .snapshot(["attention"])
        .records.map(readItem)
        .find((entry) => entry.id === parsed.value.itemId);
      if (!item || !("attemptId" in item.origin)) throw new Error("missing synthetic origin");
      const row = store.snapshot(["questions", "approvals"]).rows.find((entry) => entry.id === item.subject.id);
      if (
        row?.state !== "sending" ||
        row.fields["generation"] !== item.origin.generation ||
        row.fields["requestKey"] !== item.origin.requestKey
      )
        staleDeliveries += 1;
      delivered += 1;
      return { kind: "completed" };
    });
    const poster = new FakeNotificationPoster();
    const notifications = new NotificationWorker(store, { poster, permission: fakePermission() });
    const worker = new OutboxWorker(store, { id: "synthetic-u2" });
    try {
      for (const transcript of u2Transcripts) {
        const deliveredBefore = delivered;
        const candidatesBefore = store.snapshot(["notification_candidates"]).records.length;
        const postsBefore = poster.calls.length;
        const id = store.ports.ids.id(transcript.entity),
          commandId = store.ports.ids.id("cmd");
        const fields: JsonObject = {
          ...originFields(store),
          agent: transcript.agent,
          lane: transcript.lane,
          changeId: transcript.changeId,
          text: transcript.text,
        };
        const command = { commandId, name: "fake.ask", actor: "code:test", args: {} };
        const taskId = fields["taskId"];
        if (typeof taskId !== "string") throw new Error("missing synthetic task");
        const changes: Change[] = [
          { op: "insert", entity: transcript.entity, id, state: "pending", fields, decider: "code:test" },
        ];
        if (transcript.entity === "approval")
          changes.unshift({
            op: "insert",
            entity: "task",
            id: taskId,
            state: "waiting_approval",
            fields,
            decider: "code:test",
          });
        const ask = () =>
          store.commit(command, () => ({
            result: null,
            changes,
          }));
        const visibleAtCommit: string[] = [];
        let coordinatorEvents = 0;
        let noticedAt: number | undefined;
        const unsubscribe = store.subscribe([`${transcript.entity}s`], (event) => {
          if (event.kind === "row" && event.row.id === id && event.op === "insert") {
            visibleAtCommit.push(
              ...store
                .snapshot(["attention"])
                .records.map(readItem)
                .filter((item) => item.subject.id === id && item.state === "open")
                .map((item) => item.id),
            );
            if (visibleAtCommit.length > 0) noticedAt = coordinatorEvents;
          }
        });
        let attentionId: AttentionId | undefined;
        let answerId = store.ports.ids.id("cmd");
        let firstAnswer: Awaited<ReturnType<typeof answerAttention>> | undefined;
        const answer = () => {
          if (!attentionId) throw new Error("synthetic answer precedes question");
          return answerAttention(
            store,
            answerId,
            "owner",
            { attentionId, answer: { optionId: transcript.entity === "approval" ? "allow_once" : "yes" } },
            { approval: fakeResolver, question: fakeResolver },
          );
        };
        for (const event of transcript.events) {
          switch (event) {
            case "ask": {
              const result = await ask();
              expect(result.ok).toBe(true);
              if (transcript.entity === "approval")
                expect(store.auditTrail("task", taskId)).toContainEqual(
                  expect.objectContaining({ commandId, to: "waiting_approval" }),
                );
              expect(visibleAtCommit).toHaveLength(1);
              const item = store
                .snapshot(["attention"])
                .records.map(readItem)
                .find((entry) => entry.id === visibleAtCommit[0]);
              if (!item) throw new Error("missing same-commit synthetic item");
              attentionId = item.id;
              expect(store.auditTrail(ITEM_KIND, item.id)).toContainEqual(
                expect.objectContaining({ commandId, seq: expect.any(Number) }),
              );
              expect(store.auditTrail(ITEM_KIND, item.id)).toHaveLength(1);
              expect(
                store.auditTrail(ITEM_KIND, item.id).every((entry) => entry.seq <= (result.receipt?.seq ?? -1)),
              ).toBe(true);
              expect(store.snapshot(["notification_candidates"]).records.length - candidatesBefore).toBe(1);
              for (let claim = 0; claim < 3; claim += 1) {
                await notifications.runOnce();
                /* Drain every eligible candidate. */
              }
              expect(poster.calls.length - postsBefore).toBe(1);
              opened += 1;
              expect(item.context).toMatchObject({
                agent: transcript.agent,
                lane: transcript.lane,
                changeId: transcript.changeId,
              });
              expect(item.origin).toMatchObject({
                taskId: fields["taskId"],
                attemptId: fields["attemptId"],
                generation: 1,
                requestKey: fields["requestKey"],
              });
              contextual += 1;
              break;
            }
            case "repeat_signal":
              expect(await ask()).toMatchObject({ ok: true, duplicate: true });
              expect((await move(store, transcript.entity, id, "pending")).ok).toBe(true);
              break;
            case "coordinator_event":
              coordinatorEvents += 1;
              fixture.ports.time.advance(1);
              expect(
                store
                  .snapshot(["attention"])
                  .records.map(readItem)
                  .find((item) => item.id === attentionId)?.state,
              ).toBe("open");
              break;
            case "owner_answer":
              if (mode === "stale_before_answer")
                expect((await move(store, transcript.entity, id, "pending", undefined, { generation: 2 })).ok).toBe(
                  true,
                );
              firstAnswer = await answer();
              expect(firstAnswer).toMatchObject(
                mode === "stale_before_answer" ? { ok: false, error: { code: "stale_origin" } } : { ok: true },
              );
              break;
            case "repeat_answer":
              expect(await answer()).toMatchObject({ ...firstAnswer, duplicate: true });
              answerId = store.ports.ids.id("cmd");
              expect(await answer()).toMatchObject({ ok: false, error: { code: "stale_origin" } });
              break;
            case "deliver":
              if (mode === "stale_before_send")
                expect(
                  (
                    await move(store, transcript.entity, id, "sending", undefined, {
                      requestKey: "synthetic-new-epoch",
                    })
                  ).ok,
                ).toBe(true);
              await worker.drain();
              await worker.idle();
              break;
          }
        }
        const matches = store
          .snapshot(["attention"])
          .records.map(readItem)
          .filter((item) => item.subject.id === id);
        if (noticedAt === undefined) throw new Error("synthetic item was never observed");
        eventsToNotice.push(noticedAt);
        duplicateCandidates += Math.max(
          0,
          store.snapshot(["notification_candidates"]).records.length - candidatesBefore - 1,
        );
        duplicatePosts += Math.max(0, poster.calls.length - postsBefore - 1);
        duplicateItems += Math.max(0, matches.length - 1);
        expect(matches).toHaveLength(1);
        expect(delivered - deliveredBefore).toBe(mode === "current" ? 1 : 0);
        unsubscribe();
      }
      expect({ opened, contextual, duplicateItems, staleDeliveries, delivered }).toEqual({
        opened: 27,
        contextual: 27,
        duplicateItems: 0,
        staleDeliveries: 0,
        delivered: mode === "current" ? 27 : 0,
      });
      const candidates = store.snapshot(["notification_candidates"]).records.length;
      const posts = poster.calls.length;
      expect({ candidates, posts, duplicateCandidates, duplicatePosts }).toEqual({
        candidates: 27,
        posts: 27,
        duplicateCandidates: 0,
        duplicatePosts: 0,
      });
      expect(eventsToNotice).toHaveLength(27);
      expect(eventsToNotice.filter((events) => events === 0)).toHaveLength(27);
      const maxEventsToNotice = Math.max(...eventsToNotice);
      expect(worker.failures).toEqual([]);
      console.log(
        `Synthetic U2 (${mode}): ${opened}/27 same-commit items; ${contextual}/27 named contexts; ${duplicateItems} duplicates; ${staleDeliveries} stale deliveries; ${delivered} current deliveries; ${candidates} candidates; ${posts} posts; ${duplicateCandidates} duplicate candidates; ${duplicatePosts} duplicate posts; max events to notice ${maxEventsToNotice}.`,
      );
    } finally {
      worker.stop();
      store.close();
    }
  },
);
