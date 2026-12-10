// Generated-sequence suites for claim fencing (INV-OUTBOX-003) and the send gate (INV-OUTBOX-004).
// Each runs fast-check over one store (fsync off: these test logic, not durability) and counts
// violations instead of stopping at the first, so the acceptance suite can print the numbers.
import type { EffectId } from "@talktalk/protocol";
import * as fc from "fast-check";

import { resultHandler } from "../outbox-rules.ts";
import type { ExecutorResult } from "../registry.ts";
import type { Store } from "../store.ts";
import { OutboxWorker } from "../worker.ts";
import { commitWrites, createTask, effect, enqueue, fakeStore, FX } from "./fixture.ts";

const LEASE_MS = 1_000;
const WORKERS = ["w0", "w1"] as const;

type Op =
  | { readonly kind: "claim"; readonly worker: number }
  | { readonly kind: "expire" }
  | { readonly kind: "in_flight"; readonly worker: number }
  | { readonly kind: "result"; readonly worker: number; readonly result: ExecutorResult["kind"] };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("claim" as const), worker: fc.integer({ min: 0, max: 1 }) }),
  fc.record({ kind: fc.constant("expire" as const) }),
  fc.record({ kind: fc.constant("in_flight" as const), worker: fc.integer({ min: 0, max: 1 }) }),
  fc.record({
    kind: fc.constant("result" as const),
    worker: fc.integer({ min: 0, max: 1 }),
    result: fc.constantFrom("completed" as const, "failed" as const, "ambiguous" as const),
  }),
);

export interface ClaimReport {
  readonly sequences: number;
  readonly operations: number;
  readonly doubleClaims: number;
  readonly staleAccepted: number;
}

async function submit(
  store: Store,
  worker: string,
  outboxId: Parameters<typeof resultHandler>[1]["outboxId"],
  claimEpoch: number,
  kind: ExecutorResult["kind"],
) {
  const args = { outboxId, claimEpoch, result: { kind } };
  return store.commitInternal(
    { commandId: store.ports.ids.id("cmd"), name: `effect.${kind}`, args, actor: `code:test.${worker}` },
    resultHandler(store.registry, args),
  );
}

/** Two workers claim, lose leases, go in flight and report results on one row per sequence. */
export async function claimFencing(numRuns: number, seed = 42): Promise<ClaimReport> {
  const { store, ports } = fakeStore(seed, { volatile: true });
  const report = { sequences: 0, operations: 0, doubleClaims: 0, staleAccepted: 0 };
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 8 }), async (ops) => {
      report.sequences += 1;
      const id = await enqueue(store, effect(FX.once, "fence"));
      const held: (number | undefined)[] = [undefined, undefined];
      for (const op of ops) {
        report.operations += 1;
        const before = store.outbox.row(id);
        if (before === undefined) throw new Error("row vanished");
        if (op.kind === "expire") {
          ports.time.advance(LEASE_MS + 1);
          await store.outbox.expireLeases();
        } else if (op.kind === "claim") {
          const epoch = await store.outbox.claim(id, WORKERS[op.worker] ?? "w", LEASE_MS);
          // Only a pending row may be claimed: anything else is a second live claim (or a resend).
          if (epoch !== undefined && before.status !== "pending") report.doubleClaims += 1;
          held[op.worker] = epoch ?? held[op.worker];
        } else if (op.kind === "in_flight") {
          const epoch = held[op.worker];
          if (epoch === undefined) continue;
          const gate = await store.outbox.markInFlight(id, epoch, WORKERS[op.worker] ?? "w");
          if (gate.ok && (before.status !== "claimed" || before.claimEpoch !== epoch)) report.staleAccepted += 1;
        } else {
          const epoch = held[op.worker] ?? 0;
          const outcome = await submit(store, WORKERS[op.worker] ?? "w", id, epoch, op.result);
          const fresh = before.status === "in_flight" && before.phase === "run" && before.claimEpoch === epoch;
          const after = store.outbox.row(id);
          if (outcome.ok && !fresh) report.staleAccepted += 1;
          if (!fresh && (after?.status !== before.status || after.claimEpoch !== before.claimEpoch))
            report.staleAccepted += 1;
        }
        const row = store.outbox.row(id);
        const live = held.filter(
          (epoch) => epoch === row?.claimEpoch && (row?.status === "claimed" || row?.status === "in_flight"),
        );
        if (live.length > 1) report.doubleClaims += 1;
      }
    }),
    { numRuns, seed, endOnFailure: true },
  );
  store.close();
  return report;
}

export interface GateReport {
  readonly sequences: number;
  readonly changed: number;
  readonly changedSuperseded: number;
  readonly changedExecuted: number;
  readonly unchangedExecuted: number;
  readonly unchanged: number;
}

/** Enqueue with a precondition, maybe change it before the worker runs, and count what is sent. */
/** When the precondition changes: never, before any claim, or between a claim and its in_flight mark. */
type GateChange = "none" | "before_claim" | "after_claim";

/**
 * Enqueue rows with a precondition on one serial key, change the precondition at a generated point,
 * and count what is sent. `after_claim` claims the first row itself, commits the change, and only
 * then asks for `in_flight`: the send gate must re-check inside that transaction.
 */
export async function sendGate(numRuns: number, seed = 7): Promise<GateReport> {
  const { store, log } = fakeStore(seed, { volatile: true });
  const worker = new OutboxWorker(store, { id: "gate" });
  const report = {
    sequences: 0,
    changed: 0,
    changedSuperseded: 0,
    changedExecuted: 0,
    unchangedExecuted: 0,
    unchanged: 0,
  };
  const bump = (task: string) =>
    commitWrites(store, {
      changes: [
        {
          op: "update",
          entity: "task",
          id: task,
          expectedVersion: 1,
          fields: { generation: 2 },
          decider: "rule:test.supersede",
        },
      ],
    });
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom<GateChange>("none", "before_claim", "after_claim"),
      fc.integer({ min: 1, max: 3 }),
      async (change, effects) => {
        report.sequences += 1;
        const task = store.ports.ids.id("task");
        await commitWrites(store, createTask(task, 1));
        const ids: EffectId[] = [];
        for (let i = 0; i < effects; i += 1) {
          const preconditions = [{ kind: "fixture.generation", ref: task, expected: 1 }];
          ids.push(await enqueue(store, effect(FX.once, `${task}:${i}`, { serialKey: task, preconditions })));
        }
        const sentBefore = log.length;
        let gateSends = 0;
        if (change === "before_claim") await bump(task);
        if (change === "after_claim") {
          const [first] = ids;
          const epoch = first === undefined ? undefined : await store.outbox.claim(first, "racer", 60_000);
          await bump(task);
          if (epoch !== undefined && first !== undefined && (await store.outbox.markInFlight(first, epoch, "racer")).ok)
            gateSends += 1;
        }
        for (let round = 0; round < effects + 1 && store.outbox.claimable().length > 0; round += 1) {
          await worker.drain();
          await worker.idle();
        }
        const sent = gateSends + log.slice(sentBefore).filter((execution) => ids.includes(execution.id)).length;
        if (change === "none") {
          report.unchanged += ids.length;
          report.unchangedExecuted += sent;
        } else {
          report.changed += ids.length;
          report.changedExecuted += sent;
          report.changedSuperseded += ids.filter((id) => store.outbox.row(id)?.reason === "precondition_failed").length;
        }
      },
    ),
    { numRuns, seed },
  );
  store.close();
  return report;
}
