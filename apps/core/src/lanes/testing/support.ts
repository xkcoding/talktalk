// Test support for the lanes suites: temp dirs under the isolated TMPDIR, a store opened with the
// lanes registration, and a sink that records each applied journal record as one audit row so a
// test can count applications (a duplicate apply would be a second row).
import { describe } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { LaneId } from "@talktalk/protocol";

import type { Ports } from "../../kernel/ports.ts";
import { failure } from "../../store/errors.ts";
import { startStore } from "../../store/recovery.ts";
import { Registry } from "../../store/registry.ts";
import type { Store } from "../../store/store.ts";
import type { LaneRecordSink } from "../endpoint/apply.ts";

export const LANE_A: LaneId = "lane_01JF0000000000000000000001";
export const LANE_B: LaneId = "lane_01JF0000000000000000000002";

/** A fresh real-path directory under the isolated TMPDIR. */
export function tempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`)));
}

export async function openLaneStore(file: string, ports: Ports, volatile = false): Promise<Store> {
  return startStore({
    path: file,
    registry: new Registry(),
    ports,
    ...(volatile ? { hooks: { volatileForTests: true } } : {}),
  });
}

export const auditSink: LaneRecordSink = (_ctx, laneId, record) => ({
  audit: [
    {
      entity: "lane.record",
      id: `${laneId}:${record.offset}`,
      decider: "code:lanes.test-sink",
      refs: { dir: record.dir, connEpoch: record.connEpoch },
    },
  ],
});

/**
 * Makes `store.commit` answer `store_busy` (nothing committed) for a `lane.record` command whenever
 * `busy(args)` says so: the transient failure a lane record apply must retry, never skip.
 */
const argsOf = (args: unknown): Readonly<Record<string, unknown>> =>
  typeof args === "object" && args !== null && !Array.isArray(args) ? { ...args } : {};

export function injectStoreBusy(store: Store, busy: (args: Readonly<Record<string, unknown>>) => boolean): void {
  const commit = store.commit.bind(store);
  const injected: Store["commit"] = async (command, handler) =>
    command.name === "lane.record" && busy(argsOf(command.args))
      ? { ok: false, error: failure("store_busy", "injected: database is busy"), duplicate: false }
      : commit(command, handler);
  Object.assign(store, { commit: injected });
}

/** How often each offset of `laneId` was applied through `auditSink`. */
export function applications(store: Store, laneId: LaneId, offsets: readonly number[]): number[] {
  return offsets.map((offset) => store.auditTrail("lane.record", `${laneId}:${offset}`).length);
}

export const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

/**
 * Real-sandbox suites need macOS (`sandbox-exec`, Seatbelt). The product targets macOS only
 * (D-010); on the Linux CI job these suites are reported as skipped, not passed.
 */
export const describeOnMacOS = process.platform === "darwin" ? describe : describe.skip;

/** Prints one acceptance metric (spec "Acceptance metrics") in a form the CI log can be read for. */
export function reportMetric(name: string, value: string | number, target: string | number): void {
  process.stdout.write(`ACCEPTANCE ${name}: ${value} (target ${target})\n`);
}
