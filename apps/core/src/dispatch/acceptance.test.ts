import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { RecordingWritePort } from "../../../../packages/testkit/src/agents/ports.ts";
import { startRun } from "../../../../packages/testkit/src/agents/scenarios.ts";
import { script, emit, expectTurnStart } from "../../../../packages/testkit/src/agents/script.ts";
import { tid } from "../authz/testing/builders.ts";
import { seededRandom } from "../kernel/fakes.ts";
import { digest } from "./digest.ts";
import { naming } from "./dispatch-txn.ts";
import { repair } from "./domain/fix-rounds.ts";
import { initial, move } from "./domain/task-machine.ts";
import { durability } from "./durability.ts";
import { checkInbound } from "./inbound.ts";
import { injectionScan } from "./injection-scan.ts";
import { review } from "./review-actions.ts";
import { interleave } from "./send-campaign.ts";
import { repository } from "./testing.ts";
import { sampleCandidate, verifying } from "./verification-fixture.ts";
import { recheckCandidate } from "./verification-port.ts";
import { createTree } from "./worktree.ts";
import { writingRace } from "./writing-race.ts";

function metric(name: string, value: number, min = 0) {
  console.info(name + " | " + value + " | target " + (min ? ">= " : "= ") + min);
  if (min) expect(value).toBeGreaterThanOrEqual(min);
  else expect(value).toBe(0);
}
test("INV-DISPATCH-002 INV-DISPATCH-003 fencing metrics", async () => {
  const random = seededRandom(23);
  const a = move(initial(tid("task", 1), tid("attempt", 1), tid("lane", 1)), "running");
  let stale = 0,
    checked = 0;
  for (let i = 0; i < 10000; i++) {
    const n = 2 + Math.floor(random.next() * 1000);
    const ref = {
      ...a,
      ...[{ generation: n }, { attemptId: tid("attempt", n) }, { taskId: tid("task", n) }, {}][i % 4],
    };
    if (!checkInbound(a, i % 4 === 3 ? tid("lane", n) : a.laneId, ref)) stale++;
    checked++;
  }
  metric("fuzzed stale events", checked, 10000);
  metric("stale events admitted", stale);
  const c = await interleave(() => new RecordingWritePort());
  metric("interleaving seeds", c.runs, 5000);
  metric("deliveries after cancel or retry", c.violations);
}, 1_800_000);
test("INV-DISPATCH-007 durability metrics", async () => {
  const c = await durability(async (identity, prompt) => {
    const run = await startRun(
      "in-process",
      script("restart", [emit("session/started", { sessionId: "s" }), expectTurnStart(1, prompt)]),
      { identity },
    );
    await run.log.until("session.started");
    return { session: run.session, writes: run.writes.writes };
  });
  metric("crash and restart runs", c.runs, 1000);
  metric("once sends repeated", c.repeated);
  metric("journal applications skipped", c.skipped);
  metric("journal applications duplicated", c.duplicates);
  metric("lanes stopped by core restart", c.stopped);
}, 600_000);
test("INV-DISPATCH-005 INV-DISPATCH-006 verification gates", async () => {
  metric("verification on moving worktree", await writingRace());
  const { repo, baseSha } = repository(),
    place = naming(repo, "example", 1);
  createTree({ ...place, repo, baseSha });
  const path = place.worktreePath;
  const c = { ...sampleCandidate, ...digest(path) };
  const { store, command, a, read, report } = await verifying(repo, c);
  try {
    await report("pass");
    await store.commit(command("task.accept"), review(a.taskId, { type: "accept", candidateSha: c.candidateSha }));
    expect(read()?.state).toBe("finalizing");
    writeFileSync(join(path, "edit"), "owner");
    const check = await store.commit(command("candidate.recheck"), recheckCandidate(a.taskId, a.attemptId, c, path));
    if (!check.ok) throw new Error(check.error.message);
    metric(
      "final actions allowed after edit without re-verification",
      Number(check.value["valid"] !== false || read()?.state !== "verifying"),
    );
    let excess = 0;
    for (const max of [0, 1, 2, 3, 5]) {
      let state = move(a, "verifying"),
        sent = 0;
      for (let i = 0; i < 5; i++) {
        const result = repair(state, "code_fail", max, true);
        if (!result.turn) break;
        sent++;
        state = move(result.attempt, "verifying");
      }
      excess += Math.max(0, sent - Math.min(max, 2));
    }
    metric("fix turns over cap", excess);
  } finally {
    store.close();
  }
}, 30000);
test("INV-DISPATCH-011 exact secret scan", async () => {
  metric(
    "secret hits outside memory and agent spawn environment",
    (await injectionScan(true)) + (await injectionScan(false)),
  );
}, 30000);
