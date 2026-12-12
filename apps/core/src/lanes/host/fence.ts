// Outbound write fencing in the lane host (design D4, INV-LANE-002), sans-IO. A write is sent only
// when it arrived on the connection holding the current lane lease (the newest authenticated core
// connection) and its claim epoch is not older than the newest epoch seen for its outbox row. This
// is a second fence behind core-store's send gate: it never decides whether a write should be
// sent, only whether it is fresh.
import type { EffectId } from "@talktalk/protocol";

export type FenceVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "superseded_lease" | "stale_claim"; readonly newest: number };

export class WriteFence {
  readonly #maxEpoch = new Map<EffectId, number>();
  #lease = 0;

  /** The lease of a newly authenticated core connection; every older lease is superseded. */
  grant(): number {
    this.#lease += 1;
    return this.#lease;
  }

  get lease(): number {
    return this.#lease;
  }

  /** Checks a write and, if it arrived under the current lease, remembers its claim epoch. */
  admit(lease: number, outboxId: EffectId, claimEpoch: number): FenceVerdict {
    if (lease !== this.#lease) return { ok: false, reason: "superseded_lease", newest: this.#lease };
    const newest = this.#maxEpoch.get(outboxId) ?? 0;
    if (claimEpoch < newest) return { ok: false, reason: "stale_claim", newest };
    this.#maxEpoch.set(outboxId, claimEpoch);
    return { ok: true };
  }
}
