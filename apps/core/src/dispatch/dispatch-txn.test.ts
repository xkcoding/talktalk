import { expect, test } from "bun:test";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { capabilities } from "../authz/testing/builders.ts";
import { Redactor } from "../secrets/redaction.ts";
import { InjectedCrash } from "../store/testing/faults.ts";
import { count, exec } from "../store/testing/fixture.ts";
import { cancel } from "./cancel.ts";
import { createTask, dispatch } from "./dispatch-txn.ts";
import { fixture, request } from "./fixture.ts";
import { git, run } from "./git.ts";
import { decodeTask } from "./rows.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test("INV-AUTHZ-003 every dispatch statement rolls back task, attempt, mandate and outbox together", async () => {
  let end = 0;
  for (let point = 0; point <= end + 1; point++) {
    let active = false,
      hit = false;
    const fault = () => {
      hit = true;
      throw new InjectedCrash();
    };
    const { store, path, start } = await fixture({
      afterStatement: (n) => {
        if (active) {
          if (!point) end = n;
          else if (point === n) fault();
        }
      },
      beforeCommit: () => {
        if (active && point === end + 1) fault();
      },
    });
    active = true;
    const result = await start();
    store.close();
    expect(result.ok).toBe(point === 0);
    expect(hit).toBe(point !== 0);
    for (const table of ["dispatch_tasks", "dispatch_attempt", "dispatch_binding", "outbox"])
      expect(count(path, table)).toBe(point === 0 ? 1 : 0);
    expect(count(path, "audit", "entity = ?", "mandate")).toBe(point === 0 ? 1 : 0);
  }
  expect(end).toBeGreaterThan(6);
}, 30_000);
test("INV-DISPATCH-008 transaction rechecks duplicates; INV-AUTHZ-003 corrupt mandate prevents execution", async () => {
  const { store, path, start } = await fixture();
  try {
    expect((await start()).ok).toBe(true);
    expect(await start()).toMatchObject({ ok: false, error: { details: { reason: "active_lane_exists" } } });
    const rows = store.snapshot(["tasks"]).rows;
    expect(rows).toHaveLength(1);
    expect(decodeTask(rows[0])).toMatchObject({ a: { state: "queued", generation: 1 }, mandate: { version: 1 } });
    const [effect] = store.outbox.rows();
    if (!effect) throw new Error("Missing worktree");
    exec(path, "UPDATE dispatch_tasks SET fields=json_remove(fields, '$.mandate')");
    const epoch = await store.outbox.claim(effect.id, "worker", 1000);
    expect(await store.outbox.markInFlight(effect.id, epoch ?? 0, "worker")).toEqual({
      ok: false,
      reason: "superseded",
    });
    expect(store.outbox.row(effect.id)?.reason).toBe("precondition_failed");
  } finally {
    store.close();
  }
});
test("INV-DISPATCH-013 public dispatch validates the committed checkout before writing", async () => {
  const { store, command } = await fixture();
  try {
    const { repo, baseSha } = await repository();
    const config = { repo, capabilities: capabilities(), redactor: new Redactor(), targetBranch: "main" };
    expect((await dispatch(store, command("task.dispatch"), request, config)).ok).toBe(true);
    expect(store.snapshot(["tasks"]).rows[0]?.fields["baseSha"]).toBe(baseSha);
    expect(await dispatch(store, command("task.dispatch"), request, config)).toMatchObject({
      ok: false,
      error: { details: { reason: "active_lane_exists" } },
    });
    expect(store.outbox.rows()).toHaveLength(1);
  } finally {
    store.close();
  }
});

test("INV-DISPATCH-013 shared clone keeps the owner's alternates and refuses later edits", async () => {
  const { store, command } = await fixture();
  try {
    const source = await repository();
    const repo = source.repo + "-shared";
    expect((await run(source.repo, ["git", "clone", "--shared", source.repo, repo])).ok).toBe(true);
    const config = { repo, capabilities: capabilities(), redactor: new Redactor(), targetBranch: "main" };
    expect((await dispatch(store, command("task.dispatch"), request, config)).ok).toBe(true);
    const task = decodeTask(store.snapshot(["tasks"]).rows[0]);
    if (!task) throw new Error("missing task");
    expect(task.row.fields["alternatesDigest"]).toMatch(/^sha256:/);
    expect((await createTree(store.outbox.rows()[0]?.payload)).kind).toBe("completed");
    expect((await git(task.place, ["rev-parse", "HEAD"])).toString().trim()).toBe(source.baseSha);
    const file = join(repo, ".git/objects/info/alternates");
    writeFileSync(file, "changed\n");
    for (const change of ["replace", "remove"]) {
      if (change === "remove") unlinkSync(file);
      expect(await dispatch(store, command("task.dispatch"), { ...request, changeId: "other" }, config)).toMatchObject({
        ok: false,
        error: { details: { output: expect.stringContaining("对象库") } },
      });
      expect(await git(task.place, ["--version"]).catch((error: unknown) => error)).toMatchObject({
        message: expect.stringContaining("对象库"),
      });
    }
  } finally {
    store.close();
  }
}, 30000);

test("INV-DISPATCH-013 finished lane cannot supply the next dispatch's alternates baseline", async () => {
  const { store, command } = await fixture();
  try {
    const { repo, baseSha } = await repository();
    const config = { repo, capabilities: capabilities(), redactor: new Redactor(), targetBranch: "main" };
    const start = () => dispatch(store, command("task.dispatch"), request, config);
    expect((await start()).ok).toBe(true);
    const task = decodeTask(store.snapshot(["tasks"]).rows[0]);
    if (!task) throw new Error("missing task");
    expect((await createTree(store.outbox.rows()[0]?.payload)).kind).toBe("completed");
    const borrowed = await repository();
    const file = join(repo, ".git/objects/info/alternates");
    writeFileSync(file, join(borrowed.repo, ".git/objects") + "\n");
    expect((await store.commit(command("cancel"), cancel(task.a.taskId))).ok).toBe(true);
    expect(store.snapshot(["tasks"]).rows[0]?.state).toBe("cancelled");
    expect(await start()).toMatchObject({
      ok: false,
      error: { details: { output: expect.stringContaining("对象库") } },
    });
    unlinkSync(file);
    expect((await start()).ok).toBe(true);
    expect(store.snapshot(["tasks"]).rows[1]?.fields["baseSha"]).toBe(baseSha);
  } finally {
    store.close();
  }
}, 30000);

test("INV-DISPATCH-013 racing first dispatch cannot replace the stored repository pin", async () => {
  const { store, command, start } = await fixture();
  try {
    expect((await start()).ok).toBe(true);
    const base = {
      baseSha: "a".repeat(40),
      validateDigest: "sha256:" + "b".repeat(64),
      targetBranch: "main",
      alternatesDigest: "sha256:" + "c".repeat(64),
    };
    const submit = createTask({ ...request, changeId: "other" }, base, {
      repo: "/fixture/repo",
      capabilities: capabilities(),
    });
    expect(await store.commit(command("task.dispatch"), submit)).toMatchObject({
      ok: false,
      error: { details: { output: expect.stringContaining("对象库") } },
    });
  } finally {
    store.close();
  }
});
