// Acceptance metrics (task 6.2, spec "Acceptance metrics"). This file measures two of the five
// counts; the others are printed by their suites in the same run:
//   escalation 49/49            apps/core/src/lanes/escalation.test.ts (macOS)
//   processes ended by restart  apps/core/src/lanes/restart.test.ts
//   secret hits on disk         apps/core/src/lanes/host/redaction.test.ts
import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { PROTOCOL_VERSION, type EffectId } from "@talktalk/protocol";

import { fakePorts } from "../kernel/fakes.ts";
import { applyLaneRecord } from "./endpoint/apply.ts";
import type { TtFrame } from "./endpoint/endpoint.ts";
import { AckState, ackedOffsetFile } from "./journal/acked.ts";
import { openJournalFile } from "./journal/file.ts";
import { Journal } from "./journal/journal.ts";
import type { JournalPayload } from "./journal/record.ts";
import { ATTEMPT, nextEvent, shortRoot, TASK } from "./testing/core.ts";
import { hostRig } from "./testing/host.ts";
import {
  applications,
  auditSink,
  LANE_A,
  LANE_B,
  openLaneStore,
  range,
  reportMetric,
  tempDir,
} from "./testing/support.ts";
import { TtServer } from "./tt-server/server.ts";

const FIXTURES = path.join(import.meta.dir, "../../../../packages/testkit/src/agents/fixtures");
const OUTBOX: EffectId = "effect_01JF00000000000000000000F1";
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** A replay transcript as journal payloads: agent lines are `in`, client lines are `out` writes. */
function transcript(file: string): { payload: JournalPayload; connEpoch: number }[] {
  const lines = fs.readFileSync(path.join(FIXTURES, file), "utf8").trim().split("\n").slice(1);
  return lines.map((line) => {
    const entry: unknown = JSON.parse(line);
    const field = (key: string): unknown =>
      typeof entry === "object" && entry !== null ? Reflect.get(entry, key) : undefined;
    const frame = JSON.stringify(field("frame") ?? field("raw") ?? null);
    const connEpoch = Number(field("connEpoch") ?? 1);
    return field("direction") === "client-to-agent"
      ? { payload: { dir: "out", outboxId: OUTBOX, claimEpoch: 1, line: frame }, connEpoch }
      : { payload: { dir: "in", line: frame }, connEpoch };
  });
}

/**
 * Kills the core at record `kill` — before its commit, or after its commit but before its ack —
 * then restarts it on the same database and catches up from the lane host's acknowledged offset.
 */
async function killAt(
  records: readonly { payload: JournalPayload; connEpoch: number }[],
  kill: number,
  window: "before_commit" | "before_ack",
) {
  const dir = tempDir("fault");
  const journal = Journal.open(openJournalFile(path.join(dir, "journal.ndjson")));
  for (const [n, { payload, connEpoch }] of records.entries())
    journal.append(payload, connEpoch, { wallMs: n, monoMs: n });
  const ack = new AckState(ackedOffsetFile(path.join(dir, "acked.json")));
  const ports = fakePorts();
  const dbPath = path.join(dir, "core.db");
  const first = await openLaneStore(dbPath, ports, true);
  const committed = window === "before_ack" ? kill + 1 : kill;
  for (const record of journal.after(-1).slice(0, committed)) {
    await applyLaneRecord(first, LANE_A, record, auditSink);
    if (record.offset < kill) ack.ack(record.offset, journal.head);
  }
  first.close(); // SIGKILL equivalent
  const second = await openLaneStore(dbPath, ports, true);
  for (const record of ack.replay(journal, -1)) {
    const outcome = await applyLaneRecord(second, LANE_A, record, auditSink);
    if (outcome.kind === "applied" || outcome.kind === "duplicate") ack.ack(outcome.offset, journal.head);
  }
  const counts = applications(second, LANE_A, range(0, journal.head));
  second.close();
  return { lost: counts.filter((count) => count === 0).length, duplicated: counts.filter((count) => count > 1).length };
}

test("INV-DISPATCH-007 journal fault injection: core killed at every offset of every replay transcript", async () => {
  const files = fs.readdirSync(FIXTURES).filter((file) => /^fake-.*\d\.ndjson$/.test(file));
  expect(files.length).toBeGreaterThanOrEqual(4);
  const totals = { runs: 0, lost: 0, duplicated: 0 };
  for (const file of files) {
    const records = transcript(file);
    for (const kill of range(0, records.length - 1)) {
      for (const window of ["before_commit", "before_ack"] as const) {
        const result = await killAt(records, kill, window);
        totals.runs += 1;
        totals.lost += result.lost;
        totals.duplicated += result.duplicated;
      }
    }
  }
  reportMetric(
    `journal fault injection (${totals.runs} kill points)`,
    `${totals.lost} lost, ${totals.duplicated} duplicated`,
    "0 lost, 0 duplicated",
  );
  expect(totals).toMatchObject({ lost: 0, duplicated: 0 });
}, 60_000);

test("INV-DISPATCH-009 accepted cross-lane or stale-generation tt calls: 0", async () => {
  const forwarded: TtFrame[] = [];
  const rig = await hostRig({
    tt: async (_laneId, call) => (forwarded.push(call), { ok: true, value: { applied: true } }),
  });
  const root = shortRoot();
  roots.push(root);
  const socketPath = path.join(root, "tt.sock");
  await TtServer.start(rig.host, {
    socketPath,
    taskId: TASK,
    attemptId: ATTEMPT,
    generation: 3,
    worktree: tempDir("wt"),
    artifactDir: tempDir("artifacts"),
  });
  const ready = nextEvent(rig.endpoint, (event) => event.kind === "connected");
  rig.connect();
  await ready;
  const bad = [
    ...[1, 2, 4].map((generation) => ({ generation })),
    { attemptId: "attempt_01JF0000000000000000000099" },
    { taskId: "task_01JF0000000000000000000099" },
    { taskId: "task_01JF0000000000000000000099", attemptId: "attempt_01JF0000000000000000000099", laneId: LANE_B },
  ];
  for (const [index, overrides] of bad.entries()) {
    const frame = {
      type: "tt.call",
      protocolVersion: PROTOCOL_VERSION,
      callId: `call_01JF000000000000000000000${index}`,
      taskId: TASK,
      attemptId: ATTEMPT,
      generation: 3,
      op: "report",
      args: { kind: "progress", summary: "x" },
      ...overrides,
    };
    await new Promise<void>((resolve) => {
      void Bun.connect({
        unix: socketPath,
        socket: {
          open: (socket) => void socket.write(`${JSON.stringify(frame)}\n`),
          data: () => undefined,
          close: () => resolve(),
        },
      });
    });
  }
  reportMetric("accepted cross-lane or stale-generation tt calls", forwarded.length, 0);
  expect(forwarded).toEqual([]);
});
