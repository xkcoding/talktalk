// Liveness for restart recovery (spec "Liveness probe for recovery", "Agent exit and lane host
// loss are reported as facts"; overview §8.2): a live lane host answers with its lane id, epoch,
// last offset and agent state; a lane host that is gone is reported lost, with the journal head
// as the last record that exists, and a lane-lost fact is committed exactly once per lane host.
import { createHash } from "node:crypto";
import fs from "node:fs";

import type { CommandId, LaneId } from "@talktalk/protocol";

import type { Scheduler } from "../../kernel/ports.ts";
import type { Store } from "../../store/store.ts";
import type { HandlerContext, Writes } from "../../store/types.ts";
import { decodeRecord } from "../journal/record.ts";
import { hostAlive, journalPath, readLaneRecord } from "../records.ts";
import type { LaneEndpoint, LaneStatusFrame } from "./endpoint.ts";

export type ProbeResult =
  | { readonly state: "live"; readonly status: LaneStatusFrame }
  /** The process exists but did not answer within the bound. */
  | { readonly state: "unresponsive"; readonly journalHead: number }
  /** No lane host: no record exists beyond `journalHead`. */
  | { readonly state: "lost"; readonly journalHead: number };

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function derivedId(text: string): CommandId {
  const digest = createHash("sha256").update(text).digest();
  let body = "";
  for (let i = 0; i < 26; i += 1) body += CROCKFORD.charAt((digest[i] ?? 0) % 32);
  return `cmd_${body}`;
}

/** Last complete record's offset in a journal file, read-only (a torn tail is ignored); -1 if none. */
export function journalHeadOf(file: string): number {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return -1;
  }
  const lines = text.slice(0, text.lastIndexOf("\n") + 1).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const record = decodeRecord(lines[index] ?? "");
    if (record !== undefined) return record.offset;
  }
  return -1;
}

export interface LivenessOptions {
  readonly store: Store;
  readonly controlDir: string;
  readonly scheduler: Scheduler;
  /** Whether the lane's recorded host process is alive (default: pid and start time match). */
  readonly alive?: (laneId: LaneId) => boolean;
  /** The consumer's writes for a lost lane (C11: outcome_unknown or failed per §8.2). */
  readonly onLost?: (ctx: HandlerContext, laneId: LaneId) => Writes;
}

export class Liveness {
  readonly #options: LivenessOptions;
  readonly #endpoint: LaneEndpoint;
  readonly #lost = new Set<(laneId: LaneId) => void>();

  constructor(endpoint: LaneEndpoint, options: LivenessOptions) {
    this.#endpoint = endpoint;
    this.#options = options;
    endpoint.onEvent((event) => {
      if (event.kind === "closed" && !this.#alive(event.laneId)) void this.reportLost(event.laneId);
    });
  }

  /** Called once per committed lane-lost fact. */
  onLost(listener: (laneId: LaneId) => void): void {
    this.#lost.add(listener);
  }

  #alive(laneId: LaneId): boolean {
    if (this.#options.alive !== undefined) return this.#options.alive(laneId);
    const record = readLaneRecord(this.#options.controlDir, laneId);
    return record !== undefined && hostAlive(record);
  }

  /** Commits the lane-lost fact; its command id derives from (lane, host pid), so it applies once. */
  async reportLost(laneId: LaneId): Promise<boolean> {
    const hostPid = readLaneRecord(this.#options.controlDir, laneId)?.hostPid ?? 0;
    const outcome = await this.#options.store.commit(
      {
        commandId: derivedId(`lane.lost:${laneId}:${hostPid}`),
        name: "lane.lost",
        args: { laneId, hostPid },
        actor: "module:lanes",
      },
      (ctx) => {
        const writes = this.#options.onLost?.(ctx, laneId) ?? {};
        const own = { entity: "lane", id: laneId, to: "lost", decider: "code:lanes.liveness", refs: { hostPid } };
        return { result: null, ...writes, audit: [...(writes.audit ?? []), own] };
      },
    );
    const fresh = outcome.ok && !outcome.duplicate;
    if (fresh) for (const listener of this.#lost) listener(laneId);
    return fresh;
  }

  /**
   * Probes a lane: waits up to `boundMs` for its lane host to (re)connect, then for its answer.
   * Lost when nothing answers and the recorded process is gone.
   */
  async probe(laneId: LaneId, boundMs: number): Promise<ProbeResult> {
    if (!this.#endpoint.connected(laneId)) await this.#connected(laneId, boundMs);
    const status = await this.#endpoint.probe(laneId, boundMs);
    if (status !== undefined) return { state: "live", status };
    const journalHead = journalHeadOf(journalPath(this.#options.controlDir, laneId));
    if (this.#alive(laneId)) return { state: "unresponsive", journalHead };
    await this.reportLost(laneId);
    return { state: "lost", journalHead };
  }

  #connected(laneId: LaneId, boundMs: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        cancel();
        off();
        resolve();
      };
      const cancel = this.#options.scheduler.after(boundMs, finish);
      const off = this.#endpoint.onEvent((event) => {
        if (event.kind === "connected" && event.laneId === laneId) finish();
      });
    });
  }
}
