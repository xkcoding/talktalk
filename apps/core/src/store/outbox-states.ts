// Outbox lifecycle (overview §2.2): `pending -> claimed -> in_flight -> done | failed | unknown`,
// `pending | claimed -> superseded`, `in_flight -> pending` (idempotent re-run) and
// `unknown -> done | failed` (owner or confirmed fact). `unknown -> pending` does not exist, so no
// code path can resend an effect whose outcome is unknown (INV-OUTBOX-002).
import { StoreError } from "./errors.ts";
import type { OutboxStatus } from "./types.ts";

export const OUTBOX_TRANSITIONS: Readonly<Record<OutboxStatus, readonly OutboxStatus[]>> = {
  pending: ["claimed", "superseded"],
  claimed: ["in_flight", "pending", "superseded"],
  in_flight: ["in_flight", "done", "failed", "unknown", "pending"],
  unknown: ["done", "failed"],
  done: [],
  failed: [],
  superseded: [],
};

export function assertOutboxTransition(id: string, from: OutboxStatus, to: OutboxStatus): void {
  if (!OUTBOX_TRANSITIONS[from].includes(to)) {
    throw new StoreError("handler_failed", `outbox ${id}: ${from} -> ${to} is not an outbox transition`, {
      id,
      from,
      to,
    });
  }
}
