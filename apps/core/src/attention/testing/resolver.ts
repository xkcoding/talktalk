import type { OriginResolver } from "../answer.ts";
import { ITEM_KIND } from "../records.ts";

/** Fake domain owner used by answer and interleaving suites, with a matching outbox send gate. */
export const fakeResolver: OriginResolver = {
  isCurrent(item, ctx) {
    const row = ctx.get(item.subject.entity, item.subject.id);
    if (!row || row.fields["cleared"] === true) return { ok: false, reason: "cleared" };
    if (
      !("attemptId" in item.origin) ||
      row.fields["generation"] !== item.origin.generation ||
      row.fields["attemptId"] !== item.origin.attemptId ||
      row.fields["requestKey"] !== item.origin.requestKey
    )
      return { ok: false, reason: "task_ended" };
    return { ok: row.state === "pending" || row.state === "delivery_failed", reason: "cleared" };
  },
  delivery(item, _answer, ctx) {
    const row = ctx.get(item.subject.entity, item.subject.id);
    if (!row) throw new Error("missing origin");
    const version = ctx.record(ITEM_KIND, item.id)?.version;
    return {
      changes: [
        {
          op: "update",
          entity: row.entity,
          id: row.id,
          state: "sending",
          reason: null,
          expectedVersion: row.version,
          decider: "owner",
        },
      ],
      effect: {
        type: "fake.answer",
        payload: { itemId: item.id },
        dedupeKey: `answer:${item.id}:${version}`,
        serialKey: `answer:${row.id}`,
        subject: `${row.entity}:${row.id}`,
        preconditions: [
          {
            kind: "fake.current",
            ref: row.id,
            expected: { generation: row.fields["generation"] ?? 1, requestKey: row.fields["requestKey"] ?? null },
          },
        ],
      },
    };
  },
};
