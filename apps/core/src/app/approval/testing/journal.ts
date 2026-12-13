import type { EventOf } from "../../../adapters/contract.ts";
import type { Store } from "../../../store/store.ts";
import type { OutboxRow } from "../../../store/types.ts";
import { observe, written } from "../ack/journal.ts";
import { opened, origin, apply } from "./fixture.ts";
export async function flight(s: Store, row?: OutboxRow) {
  if (!row) throw Error("missing effect");
  const epoch = await s.outbox.claim(row.id, "worker", 15000);
  if (!epoch) throw Error("claim refused");
  return s.outbox.markInFlight(row.id, epoch, "worker");
}
export function out(s: Store, row: OutboxRow, offset = 3) {
  return apply(s, (ctx) =>
    written(ctx, origin, { offset, connEpoch: 1, outboxId: row.id, claimEpoch: row.claimEpoch }),
  );
}
export function resolved(id = 41, journalOffset = 4): EventOf<"request.resolved"> {
  return {
    type: "request.resolved",
    requestKey: opened(id).requestKey,
    origin,
    observedAt: opened(id).observedAt,
    source: { kind: "journal", laneId: origin.laneId, connEpoch: 1, journalOffset },
    resolution: "ambiguous",
  };
}
export function ack(s: Store, id = 41) {
  return apply(s, (ctx) => observe(ctx, resolved(id)));
}
