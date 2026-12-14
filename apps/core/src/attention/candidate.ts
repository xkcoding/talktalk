import type { Cancel } from "@talktalk/protocol";

import { Redactor } from "../secrets/redaction.ts";
import type { Store } from "../store/store.ts";
import type { ReadContext, RecordOp, RecordRow, StateRow } from "../store/types.ts";
import { CANDIDATE_KIND, readCandidate, type Candidate } from "./candidate-records.ts";
import { attentionStates } from "./catalogue.ts";
import { ciOutcome } from "./ci-observation.ts";
import { notificationContent } from "./content.ts";
import { episode } from "./episode.ts";
import { shouldNotify } from "./notify-rule.ts";
import type { NotificationPoster, PermissionSource, PostResult } from "./poster.ts";
import { jsonFields } from "./records.ts";

const permissionResult = (result?: PostResult) =>
  result === "permission_denied" || result === "permission_not_determined";
function update(row: RecordRow, candidate: Candidate, rule: string): RecordOp {
  return {
    op: "update",
    kind: CANDIDATE_KIND,
    id: row.id,
    expectedVersion: row.version,
    fields: jsonFields({ candidate }),
    decider: `rule:notification.${rule}`,
  };
}
function relevant(ctx: ReadContext, candidate: Candidate): boolean {
  return (
    (candidate.episode === undefined || episode(ctx, candidate.entity, candidate.id) === candidate.episode) &&
    relevantOrigin(ctx.get(candidate.entity, candidate.id), candidate)
  );
}
function relevantOrigin(origin: StateRow | undefined, candidate: Candidate): boolean {
  if (!origin || origin.state !== candidate.state || origin.since !== candidate.since) return false;
  const spec = attentionStates.find((entry) => entry.entity === origin.entity && entry.state === origin.state);
  return (
    (!spec || shouldNotify(spec, origin).notify) &&
    (candidate.outcome === undefined || candidate.outcome === ciOutcome(origin))
  );
}
type Claim = { readonly kind: "none" | "changed" } | { readonly kind: "claimed"; readonly candidate: Candidate };

interface WorkerOptions {
  readonly poster: NotificationPoster;
  readonly permission: PermissionSource;
  readonly suppress?: (candidate: Candidate) => boolean;
  readonly redactor?: Redactor;
  readonly leaseMs?: number;
  readonly timeoutMs?: number;
  readonly backoffMs?: number;
}

/** Only the core posts. C15 supplies the real helper; tests inject an in-memory poster. */
export class NotificationWorker {
  readonly #store: Store;
  readonly #options: WorkerOptions;
  #stop: (() => void) | undefined;
  #timer: Cancel | undefined;
  #running = false;
  #pending: Promise<void> = Promise.resolve();
  #wakeRequested = false;
  #resumeRequested = false;
  readonly failures: unknown[] = [];
  constructor(store: Store, options: WorkerOptions) {
    if ((options.leaseMs ?? 15000) <= (options.timeoutMs ?? 5000))
      throw new TypeError("lease must exceed post timeout");
    this.#store = store;
    this.#options = options;
  }
  start(): void {
    if (this.#stop) return;
    const changed = this.#store.subscribe(["notification_candidates"], () => this.wake());
    const permission = this.#options.permission.subscribe(() => this.wake());
    const available = this.#options.poster.subscribeAvailable?.(() => {
      this.#resumeRequested = true;
      this.wake();
    });
    this.#stop = () => {
      available?.();
      changed();
      permission();
    };
    this.wake();
  }
  stop(): void {
    this.#stop?.();
    this.#stop = undefined;
    this.#timer?.();
    this.#timer = undefined;
  }
  wake(): void {
    if (!this.#stop || this.#timer) return;
    if (this.#running) {
      this.#wakeRequested = true;
      return;
    }
    this.#timer = this.#store.ports.scheduler.after(0, () => {
      this.#timer = undefined;
      this.#pending = this.#drain();
    });
  }
  async idle(): Promise<void> {
    await this.#pending;
  }

  async #drain(): Promise<void> {
    this.#running = true;
    try {
      while (this.#stop) {
        if (this.#resumeRequested) {
          this.#resumeRequested = false;
          await this.#resumeUnavailable();
        }
        if (!(await this.runOnce()) && !this.#resumeRequested) break;
      }
    } catch (error) {
      this.failures.push(error);
    } finally {
      this.#running = false;
      if (this.#wakeRequested) {
        this.#wakeRequested = false;
        this.wake();
      }
      if (this.#stop && !this.#timer) {
        const now = this.#store.ports.clock.wallMs();
        const due = this.#store
          .snapshot(["notification_candidates"])
          .records.map(readCandidate)
          .filter(
            (candidate) =>
              ["claimed", "pending"].includes(candidate.status) &&
              candidate.attempts < 3 &&
              !permissionResult(candidate.result),
          )
          .map((candidate) => (candidate.status === "claimed" ? candidate.leaseUntil : (candidate.nextAt ?? now)))
          .filter((at) => at > now)
          .toSorted((a, b) => a - b)[0];
        if (due !== undefined)
          this.#timer = this.#store.ports.scheduler.after(due - now, () => {
            this.#timer = undefined;
            this.wake();
          });
      }
    }
  }
  async #resumeUnavailable(): Promise<void> {
    await this.#store.transact("notification.available", "module:attention", (_scope, ctx) => ({
      value: null,
      writes: {
        records: ctx.records(CANDIDATE_KIND).flatMap((row) => {
          const candidate = readCandidate(row);
          return candidate.status === "exhausted" && candidate.result === "poster_unavailable"
            ? [update(row, { ...candidate, status: "pending", attempts: 0, nextAt: ctx.nowMs }, "available")]
            : [];
        }),
      },
    }));
  }
  async runOnce(): Promise<boolean> {
    const permission = this.#options.permission.get();
    const claimed = await this.#store.transact<Claim>("notification.claim", "module:attention", (_scope, ctx) => {
      for (const row of ctx.records(CANDIDATE_KIND)) {
        const candidate = readCandidate(row);
        if (!["pending", "claimed"].includes(candidate.status)) continue;
        if (!relevant(ctx, candidate))
          return {
            value: { kind: "changed" as const },
            writes: { records: [update(row, { ...candidate, status: "expired", leaseUntil: 0 }, "expire")] },
          };
        if (candidate.status === "claimed" && candidate.leaseUntil > ctx.nowMs) continue;
        if (candidate.status === "claimed" && candidate.attempts >= 3)
          return {
            value: { kind: "changed" },
            writes: {
              records: [
                update(
                  row,
                  { ...candidate, status: "exhausted", leaseUntil: 0, result: "poster_timeout" },
                  "lease_exhausted",
                ),
              ],
            },
          };
        if (candidate.attempts >= 3 || (candidate.nextAt ?? 0) > ctx.nowMs) continue;
        if (permission.value === "denied" || permission.value === "not_determined") {
          const result = permission.value === "denied" ? "permission_denied" : "permission_not_determined";
          if (candidate.result !== result || candidate.permissionRevision !== permission.revision)
            return {
              value: { kind: "changed" as const },
              writes: {
                records: [
                  update(
                    row,
                    {
                      ...candidate,
                      status: "pending",
                      leaseUntil: 0,
                      result,
                      permissionRevision: permission.revision,
                      permissionEpoch: permission.epoch,
                    },
                    "permission_pending",
                  ),
                ],
              },
            };
          continue;
        }
        if (
          permissionResult(candidate.result) &&
          ((candidate.permissionEpoch === permission.epoch &&
            permission.revision <= (candidate.permissionRevision ?? 0)) ||
            (permission.value !== "authorized" && permission.value !== "provisional"))
        )
          continue;
        if (this.#options.suppress?.(candidate))
          return {
            value: { kind: "changed" as const },
            writes: {
              records: [update(row, { ...candidate, status: "suppressed", leaseUntil: 0 }, "visible")],
            },
          };
        const next: Candidate = {
          ...candidate,
          status: "claimed",
          attempts: candidate.attempts + 1,
          epoch: candidate.epoch + 1,
          leaseUntil: ctx.nowMs + (this.#options.leaseMs ?? 15000),
        };
        return {
          value: { kind: "claimed" as const, candidate: next },
          writes: { records: [update(row, next, "claim")] },
        };
      }
      return { value: { kind: "none" as const } };
    });
    if (claimed.kind !== "claimed") return claimed.kind === "changed";
    const candidate = claimed.candidate;
    // Owner activity may commit while the async claim returns. Recheck the durable claim before posting.
    const live = this.#store.snapshot(["notification_candidates"]).records.find((row) => row.id === candidate.key);
    if (!live || readCandidate(live).status !== "claimed" || readCandidate(live).epoch !== candidate.epoch) return true;
    const origin = this.#store
      .snapshot([this.#store.registry.entity(candidate.entity)?.topic ?? candidate.entity])
      .rows.find((row) => row.entity === candidate.entity && row.id === candidate.id);
    if (!relevantOrigin(origin, candidate)) {
      await this.#store.transact("notification.stale", "module:attention", (_scope, ctx) => {
        const row = ctx.record(CANDIDATE_KIND, candidate.key);
        if (!row || readCandidate(row).epoch !== candidate.epoch) return { value: null };
        return {
          value: null,
          writes: { records: [update(row, { ...readCandidate(row), status: "expired", leaseUntil: 0 }, "expire")] },
        };
      });
      return true;
    }
    const result = await this.#post(candidate);
    await this.#store.transact("notification.result", "module:attention", (_scope, ctx) => {
      const row = ctx.record(CANDIDATE_KIND, candidate.key);
      if (!row) return { value: null };
      const current = readCandidate(row);
      if (current.status !== "claimed" || current.epoch !== candidate.epoch || current.leaseUntil <= ctx.nowMs)
        return { value: null };
      const denied = permissionResult(result);
      // Invalid text cannot improve on retry. Preserve the existing durable failure
      // format and the actual attempt count so older readers can still show the issue.
      const invalid = result === "invalid_content";
      const exhausted = invalid || (!denied && current.attempts >= 3);
      const next: Candidate = {
        ...current,
        status: result === "posted" ? "posted" : exhausted ? "exhausted" : "pending",
        result: invalid ? "failed" : result,
        leaseUntil: 0,
        attempts: denied ? current.attempts - 1 : current.attempts,
        ...(denied ? { permissionRevision: permission.revision, permissionEpoch: permission.epoch } : {}),
        nextAt:
          denied || invalid ? ctx.nowMs : ctx.nowMs + (this.#options.backoffMs ?? 1000) * 2 ** (current.attempts - 1),
      };
      return { value: null, writes: { records: [update(row, next, "result")] } };
    });
    return true;
  }
  async #post(candidate: Candidate): Promise<PostResult> {
    const content = notificationContent(candidate, this.#options.redactor ?? new Redactor());
    let cancel: Cancel | undefined;
    const timeout = new Promise<PostResult>((resolve) => {
      cancel = this.#store.ports.scheduler.after(this.#options.timeoutMs ?? 5000, () => resolve("poster_timeout"));
    });
    try {
      return await Promise.race([
        this.#options.poster.post({ identifier: candidate.key, ...content }).catch(() => "failed" as const),
        timeout,
      ]);
    } catch {
      return "failed";
    } finally {
      cancel?.();
    }
  }
}
