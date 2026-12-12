// The lane's tt.sock server (task 5.1, INV-DISPATCH-009; INV-LANE-004 redaction).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";

import { lineRedactor } from "../host/redact.ts";
import { ATTEMPT, TASK } from "../testing/core.ts";
import { hostRig } from "../testing/host.ts";
import { LANE_A } from "../testing/support.ts";
import { refusalAudits, removeTtRoots, rigWithTt, send, ttCall } from "../testing/tt.ts";

afterAll(removeTtRoots);

describe("INV-DISPATCH-009 tt.sock is lane-scoped", () => {
  test.each([
    [
      "a stale generation",
      ttCall("report", { kind: "progress", summary: "x" }, { generation: 1 }),
      "stale_generation",
      "stale_generation",
    ],
    [
      "another attempt",
      ttCall("report", { kind: "progress", summary: "x" }, { attemptId: "attempt_01JF0000000000000000000009" }),
      "lane_mismatch",
      "foreign_attempt",
    ],
    ["an owner command (accept)", ttCall("task.accept", { taskId: TASK }), "not_permitted", "not_permitted"],
    ["an owner command (merge)", ttCall("merge", {}), "not_permitted", "not_permitted"],
    ["an artifact path with ..", ttCall("artifact.add", { path: "../outside.txt" }), "invalid_args", "invalid_args"],
    [
      "an artifact symlink leaving the worktree",
      ttCall("artifact.add", { path: "escape" }),
      "invalid_args",
      "path_outside_worktree",
    ],
  ])(
    "%s is rejected, nothing reaches the core's handler, and the refusal is audited",
    async (_name, frame, code, reason) => {
      const { rig, socketPath, calls } = await rigWithTt();
      const audited = refusalAudits(rig);
      const reply = await send(socketPath, frame);
      expect(reply).toMatchObject({ type: "tt.reply", ok: false, error: { code } });
      expect(await audited).toBe(reason);
      expect(calls).toEqual([]);
      const audit = rig.journal.after(-1).filter((record) => record.dir === "meta" && record.event === "tt.refused");
      expect(audit).toHaveLength(1);
      expect(rig.store.auditTrail("lane", LANE_A).map((row) => [row.to, row.reason, row.decider])).toEqual([
        ["tt_refused", reason, "code:lanes.tt-server"],
      ]);
    },
  );

  test("an artifact inside the worktree is forwarded with the lane's identity", async () => {
    const { socketPath, calls } = await rigWithTt(() => ({
      ok: true,
      value: { artifactId: "artifact_01JF0000000000000000000001" },
    }));
    const reply = await send(socketPath, ttCall("artifact.add", { path: "report.txt" }));
    expect(reply).toMatchObject({ ok: true, value: { artifactId: "artifact_01JF0000000000000000000001" } });
    expect(calls.map((call) => [call.op, call.taskId, call.attemptId, call.generation])).toEqual([
      ["artifact.add", TASK, ATTEMPT, 2],
    ]);
  });

  test("the same call (same client call id) twice is forwarded once and both callers get the same reply", async () => {
    const { socketPath, calls } = await rigWithTt();
    const frame = ttCall("report", { kind: "progress", summary: "half way" });
    const [first, second] = await Promise.all([send(socketPath, frame), send(socketPath, frame)]);
    const third = await send(socketPath, frame);
    expect(calls).toHaveLength(1);
    expect(first).toEqual(second);
    expect(third).toEqual(first);
    expect(first).toMatchObject({ ok: true, value: { applied: true } });
  });

  test("when the attempt is terminal tt.sock is removed and a later call fails", async () => {
    const { rig, socketPath, server } = await rigWithTt();
    expect(rig.endpoint.send(LANE_A, { type: "lane.closeTt" })).toBe(true);
    await rig.endpoint.probe(LANE_A, 1_000); // frames are handled in order: closeTt came first
    await server.closing;
    expect(server.closed).toBe(true);
    expect(fs.existsSync(socketPath)).toBe(false);
    expect(await send(socketPath, ttCall("report", { kind: "progress", summary: "late" }))).toBe("connect_failed");
  });
});

describe("INV-LANE-004 tt calls are redacted before they are journaled or forwarded", () => {
  // Fabricated at run time; short enough (<= 64 characters) to be a schema-valid op.
  const INJECTED = ["fake", "tt", crypto.randomUUID()].join("-");
  const redact = lineRedactor({ TT_FAKE_SECRET: INJECTED });

  test("an unknown op that is an injected secret is refused without echoing it anywhere", async () => {
    const { rig, socketPath, calls } = await rigWithTt(undefined, redact);
    const audited = refusalAudits(rig);
    const reply = await send(socketPath, ttCall(INJECTED, {}));
    expect(reply).toMatchObject({ ok: false, error: { code: "not_permitted" } });
    await audited;
    expect(JSON.stringify(reply)).not.toContain(INJECTED);
    expect(JSON.stringify(rig.journal.after(-1))).not.toContain(INJECTED);
    expect(JSON.stringify(rig.store.auditTrail("lane", LANE_A))).not.toContain(INJECTED);
    expect(calls).toEqual([]);
  });

  test("report and ask arguments carrying an injected secret reach the core redacted", async () => {
    const { socketPath, calls } = await rigWithTt(undefined, redact);
    await send(socketPath, ttCall("report", { kind: "progress", summary: `token is ${INJECTED}` }));
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain(INJECTED);
    expect(calls[0]?.args).toEqual({ kind: "progress", summary: "token is [redacted]" });
  });

  test("a meta record's detail is redacted before the journal", async () => {
    const rig = await hostRig({ redact });
    await rig.host.record({ dir: "meta", event: "process.start_failed", detail: { reason: `bad ${INJECTED}` } });
    expect(JSON.stringify(rig.journal.after(-1))).not.toContain(INJECTED);
  });
});
