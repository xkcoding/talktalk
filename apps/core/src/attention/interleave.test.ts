import { expect, test } from "bun:test";

import { s } from "@talktalk/protocol";

import { Interleaver, forEachSeed, seeds } from "../kernel/interleave.ts";
import { OutboxWorker } from "../store/worker.ts";
import { answerAttention } from "./answer.ts";
import { readItem } from "./records.ts";
import { enter, move, observedFixture } from "./testing/observed.ts";
import { fakeResolver } from "./testing/resolver.ts";

// Keep the same 50 schedules, with ten SQLite fixtures per test deadline under gate concurrency.
test.each([0, 10, 20, 30, 40])(
  "INV-ATTN-004 INV-APPROVAL-002: answer/clear/cancel/restart/failure schedules (offset=%s)",
  async (offset) => {
    await forEachSeed(seeds(50).slice(offset, offset + 10), async (seed) => {
      const fixture = observedFixture({ volatileForTests: true });
      let store = fixture.open(),
        model: "open" | "answered" | "superseded" = "open";
      let generation = 1,
        sends = 0;
      const expectedSchema = s.object({ generation: s.int({ min: 1 }), requestKey: s.string({ max: 512 }) });
      fixture.registry.registerPrecondition("fake.current", (ctx, ref, expected) => {
        const wanted = expectedSchema.decode(expected),
          row = ctx.get("question", ref);
        return wanted.ok &&
          row?.state === "sending" &&
          row.fields["generation"] === wanted.value.generation &&
          row.fields["requestKey"] === wanted.value.requestKey
          ? { ok: true }
          : { ok: false, detail: "origin changed" };
      });
      fixture.registry.registerEffect({ type: "fake.answer", class: "once", deadlineMs: 1000 });
      fixture.registry.registerExecutor("fake.answer", async () => {
        expect(model).toBe("answered");
        expect(generation).toBe(1);
        sends += 1;
        return { kind: "completed" };
      });
      await enter(store, "question", "question_interleave", "pending");
      const record = store.snapshot(["attention"]).records[0];
      if (!record) throw new Error("missing item");
      const item = readItem(record);
      const scheduler = new Interleaver(seed);
      const answer = async () => {
        const expected = model === "open" && generation === 1;
        const result = await answerAttention(
          store,
          store.ports.ids.id("cmd"),
          "owner",
          { attentionId: item.id, answer: { text: "Proceed" } },
          { question: fakeResolver },
        );
        expect(result.ok).toBe(expected);
        if (expected) model = "answered";
        else if (model === "open") model = "superseded";
      };
      scheduler.spawn("answer", answer);
      scheduler.spawn("second answer", answer);
      scheduler.spawn("clear", async () => {
        const state = store.snapshot(["questions"]).rows[0]?.state;
        if (state === "pending" || state === "sending") {
          expect((await move(store, "question", "question_interleave", "superseded", "cleared")).ok).toBe(true);
          model = "superseded";
        }
      });
      scheduler.spawn("cancel generation", async () => {
        generation = 2;
        const state = store.snapshot(["questions"]).rows[0]?.state;
        if (state)
          await move(
            store,
            "question",
            "question_interleave",
            state,
            state === "delivery_failed" ? "agent_disconnected" : state === "superseded" ? "cleared" : undefined,
            { generation: 2 },
          );
      });
      scheduler.spawn("restart", () => {
        store.close();
        store = fixture.open();
      });
      scheduler.spawn("delivery failure", async () => {
        if (store.snapshot(["questions"]).rows[0]?.state !== "sending") return;
        const result = await store.commit(
          { commandId: store.ports.ids.id("cmd"), name: "fake.failure", actor: "code:test", args: {} },
          (ctx) => {
            const row = ctx.get("question", "question_interleave");
            if (!row) throw new Error("missing question");
            return {
              result: null,
              changes: [
                {
                  op: "update",
                  entity: "question",
                  id: row.id,
                  expectedVersion: row.version,
                  state: "delivery_failed",
                  reason: "agent_disconnected",
                  decider: "rule:fake.failure",
                },
              ],
              supersede: [{ serialKey: `answer:${row.id}`, reason: "delivery_failed", decider: "rule:fake.failure" }],
            };
          },
        );
        expect(result.ok).toBe(true);
        model = "open";
      });
      scheduler.spawn("worker send", async () => {
        const worker = new OutboxWorker(store, { id: "fake" });
        await worker.drain();
        await worker.idle();
      });
      await scheduler.runAll();
      expect(store.snapshot(["attention"]).records.map(readItem)[0]).toMatchObject({ id: item.id, state: model });
      expect(sends).toBeLessThanOrEqual(1);
      store.close();
    });
  },
);
