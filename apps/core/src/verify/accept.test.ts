import { test, expect } from "bun:test";

import { review } from "../dispatch/review-actions.ts";
import { accept, sendBack } from "./accept.ts";
import { publish } from "./orchestrator.ts";
import { rig } from "./verification-rig.ts";

async function ready(exit: number | "unavailable" = 0, manual = false, reuse = false) {
  const r = await rig();
  const { store, command, msg, redactor, seal } = r;
  const sealed = await seal(exit, false, msg.candidate, manual, undefined, reuse);
  expect(
    (await store.commit(command("verification.result", "module:verification"), publish(msg, sealed, redactor))).ok,
  ).toBe(true);
  const { taskId, digest, candidate } = sealed.ref;
  const submit = (confirmedItemIds: string[], candidateSha = candidate.candidateSha) =>
    store.commit(command("task.accept"), accept({ taskId, candidateSha, confirmedItemIds }, digest));
  return { ...r, taskId, submit, sealed };
}
test("stale and unacknowledged accepts have no effect, audit names nine unchecked tasks", async () => {
  const { store, command, taskId, read, submit, sealed } = await ready(0, true);
  try {
    const ids = sealed.flags.map((f) => f.id);
    expect(ids).toHaveLength(9);
    expect(ids.every((id) => id.length <= 64)).toBe(true);
    expect(await submit(ids, "0".repeat(40))).toMatchObject({
      ok: false,
      error: {
        code: "precondition_failed",
        details: { reason: "stale_candidate", expectedSha: sealed.ref.candidate.candidateSha },
      },
    });
    expect(await submit([...ids.slice(1), "verification_incomplete"])).toMatchObject({
      ok: false,
      error: { details: { reason: "checklist_incomplete", missing: [ids[0]] } },
    });
    expect(
      (
        await store.commit(
          command("task.accept"),
          review(taskId, { type: "accept", candidateSha: sealed.ref.candidate.candidateSha }),
        )
      ).ok,
    ).toBe(false);
    expect(read().a.state).toBe("awaiting_review");
    expect(await submit(ids)).toMatchObject({
      ok: false,
      error: { details: { missing: ["verification_incomplete"] } },
    });
    expect((await submit([...ids, "verification_incomplete"])).ok).toBe(true);
    expect(read().a.state).toBe("finalizing");
    expect(store.auditTrail("task", taskId).find((row) => row.reason === "task.accept")?.refs).toMatchObject({
      confirmedItemIds: [...ids, "verification_incomplete"],
      unchecked: Array.from({ length: 9 }, (_, i) => String(i)),
    });
  } finally {
    store.close();
  }
});
test("incomplete requires separate acknowledgement without changing the outcome", async () => {
  const { store, submit, read, sealed } = await ready("unavailable");
  try {
    const ids = sealed.flags.map((f) => f.id);
    expect(await submit(ids)).toMatchObject({
      ok: false,
      error: { details: { missing: ["verification_incomplete"] } },
    });
    expect((await submit([...ids, "verification_incomplete"])).ok).toBe(true);
    expect(read().row.fields["evidence"]).toMatchObject({ outcome: "infra_fail" });
  } finally {
    store.close();
  }
});
test("send back stays on lane and retains evidence", async () => {
  const { store, command, read, taskId, redactor } = await ready();
  try {
    const { laneId } = read().a;
    expect((await store.commit(command("task.sendBack"), sendBack(taskId, "revise", redactor))).ok).toBe(true);
    expect(read().a).toMatchObject({ laneId, state: "running" });
    expect(store.snapshot(["verification"]).records).toHaveLength(1);
  } finally {
    store.close();
  }
});

test("ignored inputs require explicit owner acknowledgement", async () => {
  const { store, submit } = await ready(0, false, true);
  try {
    expect(await submit([])).toMatchObject({ ok: false, error: { details: { missing: ["ignored_files_reused"] } } });
    expect((await submit(["ignored_files_reused"])).ok).toBe(true);
  } finally {
    store.close();
  }
});
