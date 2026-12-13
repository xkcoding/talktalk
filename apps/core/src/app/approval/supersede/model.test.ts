import { test, expect } from "bun:test";

import { forEachSeed, Interleaver, seeds } from "../../../kernel/interleave.ts";
import { startStore } from "../../../store/recovery.ts";
import { OutboxWorker } from "../../../store/worker.ts";
import { lost } from "../delivery/failure.ts";
import { registerRecovery } from "../delivery/recover.ts";
import { apply, fixture, origin, opened } from "../testing/fixture.ts";
import { ack } from "../testing/journal.ts";
import { choose, items, network } from "../testing/owner.ts";
import { endAttempt, lingering } from "./end.ts";
test("INV-APPROVAL-001 INV-APPROVAL-002 INV-APPROVAL-003 INV-APPROVAL-006: model relay interleavings", async () => {
  await forEachSeed(seeds(32, 71), async (seed) => {
    const model = { ended: false, cleared: false, live: true },
      writes: string[] = [],
      violations: string[] = [];
    const h = await fixture(
      () =>
        model.live
          ? {
              identity: origin,
              snapshot() {
                throw Error();
              },
              async respond(answer, ctx) {
                const key = answer.requestKey;
                if (model.ended || writes.includes(key) || (model.cleared && key === opened().requestKey))
                  violations.push(key);
                writes.push(key);
                return { ok: true, value: { outboxId: ctx.outboxId, delivery: "accepted_locally" } };
              },
            }
          : undefined,
      undefined,
      true,
    );
    let s = h.store;
    registerRecovery(h.registry, () => h.ports.ids.id("cmd"));
    await apply(s, () => ({
      changes: [
        {
          op: "update",
          entity: "task",
          id: origin.taskId,
          expectedVersion: 1,
          fields: { approvalTtlMs: 1000 },
          decider: "owner",
        },
      ],
    }));
    await network(s);
    await network(s, 42, "other.example.com");
    const schedule = new Interleaver(seed);
    const end = async (cancel: boolean) => {
      if (model.ended) return;
      await apply(s, (ctx) => {
        const task = ctx.get("task", origin.taskId);
        if (!task) throw Error();
        const close = endAttempt(ctx, origin, cancel);
        return {
          ...close,
          changes: [
            ...(close.changes ?? []),
            {
              op: "update",
              entity: "task",
              id: task.id,
              expectedVersion: task.version,
              state: cancel ? "cancelled" : "failed",
              ...(cancel ? {} : { reason: "agent_exit" }),
              decider: "code:test",
            },
          ],
        };
      });
      model.ended = true;
    };
    schedule.spawn("owner answer", async () => {
      await choose(s, "allow_once");
    });
    schedule.spawn("owner cancel", () => end(true));
    schedule.spawn("agent clears", async () => {
      await ack(s);
      model.cleared = true;
    });
    schedule.spawn("agent exit", () => end(false));
    schedule.spawn("host lost", async () => {
      model.live = false;
      await apply(s, (ctx) => lost(ctx, origin));
    });
    schedule.spawn("restart", async () => {
      s.close();
      s = await startStore({ ...h, hooks: { volatileForTests: true } });
    });
    schedule.spawn("timer", async () => {
      h.ports.time.advance(1000);
      await s.settled();
    });
    schedule.spawn("grant", async () => {
      await choose(s, "allow_for_task", opened(42).requestKey);
    });
    for (let i = 0; i < 3; i++)
      schedule.spawn("send", async () => {
        const worker = new OutboxWorker(s, { id: "model" });
        await worker.drain();
        await worker.idle();
        expect(worker.failures).toEqual([]);
      });
    const count = schedule.readyCount;
    for (let step = 0; step < count; step++) {
      expect(await schedule.step()).toBe(true);
      const keys = items(s).map((i) => i.dedupeKey);
      expect(new Set(keys).size).toBe(keys.length);
      expect(violations).toEqual([]);
      if (model.ended)
        await apply(s, (ctx) => {
          expect(lingering(ctx, origin.attemptId)).toEqual([]);
          return {};
        });
    }
    s.close();
  });
}, 60000);
