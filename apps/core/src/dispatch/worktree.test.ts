import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { naming } from "./dispatch-txn.ts";
import { fixture } from "./fixture.ts";
import { git } from "./git.ts";
import { discard } from "./termination.ts";
import { repository } from "./testing.ts";
import { verifying } from "./verification-fixture.ts";
import { uncertainSetup, createTree, probeTree, registerFence, registerWorktree, followSetup } from "./worktree.ts";
test("INV-DISPATCH-008 Q3 naming and collisions preserve existing data", async () => {
  const { repo, baseSha } = await repository();
  const tree = { repo, baseSha, ...naming(repo, "example", 1) };
  expect(tree.branch).toBe("change/example");
  expect(tree.worktreePath).toBe(repo + ".worktrees/example-g1");
  expect(naming(repo, "example", 2).branch).toBe("change/example-g2");
  mkdirSync(tree.worktreePath, { recursive: true });
  const file = join(tree.worktreePath, "existing");
  writeFileSync(file, "preserved");
  expect(await createTree(tree)).toEqual({ kind: "failed", error: tree.worktreePath });
  expect(readFileSync(file, "utf8")).toBe("preserved");
  await git(repo, ["branch", tree.branch]);
  expect(await createTree({ ...tree, worktreePath: tree.worktreePath + "other" })).toEqual({
    kind: "failed",
    error: tree.branch,
  });
});
test.each([true, false])("INV-OUTBOX-002 crash after worktree claim, exact match %s", async (confirmed) => {
  const { store, start } = await fixture({}, (r) => {
    registerFence(r);
    registerWorktree(r);
  });
  const { repo, baseSha } = await repository();
  try {
    await start(repo, baseSha);
    const [row] = store.outbox.rows();
    if (!row) throw new Error("No effect");
    const epoch = await store.outbox.claim(row.id, "w", 1000);
    expect((await store.outbox.markInFlight(row.id, epoch ?? 0, "w")).ok).toBe(true);
    const path = naming(repo, "example", 1).worktreePath;
    if (confirmed) {
      expect((await createTree(row.payload)).kind).toBe("completed");
      expect(await probeTree({ ...naming(repo, "example", 1), repo, baseSha: "c".repeat(40) })).toBe(false);
    } else mkdirSync(path, { recursive: true });
    await runRecovery(store);
    const watch = await followSetup(store, "dispatch.worktree");
    const worker = new OutboxWorker(store, { id: "probe" });
    await worker.drain();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    expect(watch.failures).toEqual([]);
    expect(store.outbox.row(row.id)?.status).toBe(confirmed ? "done" : "unknown");
    expect(store.snapshot(["tasks"]).rows[0]).toMatchObject(
      confirmed
        ? { state: "queued", fields: { treeReady: true } }
        : { state: "outcome_unknown", reason: "setup_unconfirmed" },
    );
    expect(store.outbox.rows().filter((r) => r.type === "dispatch.host")).toHaveLength(confirmed ? 1 : 0);
    watch.close();
  } finally {
    store.close();
  }
});
test("INV-OUTBOX-002 unconfirmed host during setup remains unknown without respawn", async () => {
  const { store, start } = await fixture({}, (r) => {
    registerFence(r);
    registerWorktree(r);
    r.registerEffect({
      type: "dispatch.host",
      class: "probeable",
      deadlineMs: 30000,
      probe: { maxErrors: 1, run: async () => ({ kind: "not_confirmed" }) },
      onUnknown: uncertainSetup,
    });
  });
  try {
    const { repo, baseSha } = await repository();
    await start(repo, baseSha);
    const worker = new OutboxWorker(store, { id: "setup" });
    await worker.drain();
    await worker.idle();
    const host = store.outbox.claimable()[0];
    if (!host || host.type !== "dispatch.host") throw new Error("Missing host effect");
    const epoch = await store.outbox.claim(host.id, "w", 1000);
    await store.outbox.markInFlight(host.id, epoch ?? 0, "w");
    await runRecovery(store);
    await worker.drain();
    await worker.idle();
    expect(store.snapshot(["tasks"]).rows[0]).toMatchObject({ state: "outcome_unknown", reason: "setup_unconfirmed" });
    expect(store.outbox.rows().map(({ type, status }) => [type, status])).toEqual([
      ["dispatch.worktree", "done"],
      ["dispatch.host", "unknown"],
      ["dispatch.stop", "pending"],
    ]);
    expect(await probeTree(store.outbox.rows()[0]?.payload)).toBe(true);
  } finally {
    store.close();
  }
});

test("INV-DISPATCH-008 a fresh dispatch after review discard keeps the prior lane", async () => {
  const { repo, baseSha } = await repository();
  const first = { repo, baseSha, ...naming(repo, "example", 1) };
  expect((await createTree(first)).kind).toBe("completed");
  const { store, start, command, report, a } = await verifying(repo);
  try {
    await report("pass");
    expect((await store.commit(command("task.discard"), discard(a.taskId))).ok).toBe(true);
    expect((await start(repo, baseSha)).ok).toBe(true);
    const next = store.outbox.rows().find((r) => r.type === "dispatch.worktree" && r.subject !== a.taskId);
    expect(next?.payload).toMatchObject({
      generation: 1,
      branch: "change/example-g2",
      worktreePath: repo + ".worktrees/example-g2",
    });
    expect((await createTree(next?.payload)).kind).toBe("completed");
    expect(await probeTree(first)).toBe(true);
  } finally {
    store.close();
  }
}, 30000);
