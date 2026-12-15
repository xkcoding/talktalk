import { expect, test, spyOn } from "bun:test";
import { existsSync, renameSync, symlinkSync, unlinkSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { runRecovery } from "../store/recovery.ts";
import { OutboxWorker } from "../store/worker.ts";
import { naming } from "./dispatch-txn.ts";
import { fixture } from "./fixture.ts";
import { verifyRemoval } from "./git-identity.ts";
import { git, tryGit } from "./git.ts";
import { projectLane } from "./projection.ts";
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

test.each(["index.lock", "locked"])("INV-OUTBOX-002 a checkout with %s cannot be confirmed", async (file) => {
  const { repo, baseSha } = await repository();
  const tree = { repo, baseSha, ...naming(repo, "example", 1) };
  expect((await createTree(tree)).kind).toBe("completed");
  writeFileSync(join(tree.worktreeAdminDir, file), "");
  expect(await probeTree(tree)).toBe(false);
});
test("INV-DISPATCH-008 checkout has time for large trees within its effect deadline", async () => {
  const { repo, baseSha } = await repository();
  const spawn = spyOn(Bun, "spawn");
  try {
    await createTree({ repo, baseSha, ...naming(repo, "example", 1) });
    const call = spawn.mock.calls.find(
      ([args]) => Array.isArray(args) && args.includes("worktree") && args.includes("add"),
    );
    const timeout = call?.[1]?.timeout ?? 0;
    expect(timeout).toBeGreaterThanOrEqual(60000);
    expect(timeout).toBeLessThan(120000);
  } finally {
    spawn.mockRestore();
  }
});
test("INV-DISPATCH-008 interrupted checkout removes only the newly created partial tree and branch", async () => {
  const { repo, baseSha } = await repository();
  const tree = { repo, baseSha, ...naming(repo, "example", 1) };
  const interrupted = async (...args: Parameters<typeof tryGit>) => {
    const added = await tryGit(...args);
    unlinkSync(join(tree.worktreePath, "openspec/changes/example/tasks.md"));
    for (const file of ["index.lock", "locked"]) writeFileSync(join(tree.worktreeAdminDir, file), "");
    return { ...added, ok: false, interrupted: true };
  };
  expect((await createTree(tree, interrupted)).kind).toBe("failed");
  expect(existsSync(tree.worktreePath)).toBe(false);
  expect(existsSync(tree.worktreeAdminDir)).toBe(false);
  expect((await tryGit(repo, ["show-ref", "--verify", "refs/heads/" + tree.branch])).ok).toBe(false);
  expect((await git(repo, ["rev-parse", "HEAD"])).toString().trim()).toBe(baseSha);
});

test.each(["duplicate", "mismatch"])(
  "INV-DISPATCH-008 interrupted checkout with %s admin claims leaves cleanup to owner",
  async (mode) => {
    const { repo, baseSha } = await repository();
    const tree = { repo, baseSha, ...naming(repo, "example", 1) };
    const interrupted = async (...args: Parameters<typeof tryGit>) => {
      const added = await tryGit(...args);
      const claimant = mode === "duplicate" ? join(tree.gitCommonDir, "worktrees", "second") : tree.worktreeAdminDir;
      mkdirSync(claimant, { recursive: true });
      writeFileSync(join(claimant, "gitdir"), join(mode === "duplicate" ? tree.worktreePath : repo, ".git") + "\n");
      return { ...added, ok: false, interrupted: true };
    };
    const { store, start } = await fixture({}, (registry) => {
      registerFence(registry);
      registerWorktree(registry, (payload) => createTree(payload, interrupted));
    });
    try {
      expect((await start(repo, baseSha)).ok).toBe(true);
      const worker = new OutboxWorker(store, { id: "cleanup" });
      const spawn = spyOn(Bun, "spawn");
      try {
        await worker.drain();
        await worker.idle();
        expect(
          spawn.mock.calls.some(
            ([args]) => Array.isArray(args) && args.includes("worktree") && args.includes("remove"),
          ),
        ).toBe(false);
      } finally {
        spawn.mockRestore();
      }
      expect(worker.failures).toEqual([]);
      expect(existsSync(tree.worktreePath)).toBe(true);
      expect(existsSync(tree.worktreeAdminDir)).toBe(true);
      expect((await git(repo, ["rev-parse", "refs/heads/" + tree.branch])).toString().trim()).toBe(baseSha);
      const row = store.snapshot(["tasks"]).rows[0];
      if (!row) throw new Error("missing task");
      expect(projectLane(row)).toMatchObject({
        state: "failed",
        lastProgress: expect.stringContaining("未能安全清理"),
      });
      expect(store.outbox.rows().some((r) => r.type === "dispatch.host")).toBe(false);
    } finally {
      store.close();
    }
  },
);

test("INV-DISPATCH-008 a stale sibling target does not block lane removal", async () => {
  const { repo, baseSha } = await repository();
  const lane = naming(repo, "example", 1);
  expect((await createTree({ ...lane, repo, baseSha })).kind).toBe("completed");
  const old = join(repo + ".manual", "old");
  await git(repo, ["worktree", "add", "--detach", old, baseSha]);
  const verify = () => verifyRemoval(lane.gitCommonDir, lane.worktreePath);
  expect(verify).not.toThrow();
  // Leave the registration in Git, just as a manual removal without prune would.
  renameSync(old, old + "-moved");
  const reverse = join(lane.gitCommonDir, "worktrees", "old", "gitdir");
  const original = readFileSync(reverse);
  writeFileSync(reverse, join(lane.worktreePath, ".git") + "\n");
  expect(verify).toThrow("Ambiguous worktree owner");
  unlinkSync(reverse);
  expect(verify).toThrow("ENOENT");
  writeFileSync(reverse, original);
  symlinkSync(old, old);
  expect(verify).toThrow("ELOOP");
  unlinkSync(old);
  expect(verify).not.toThrow();
  await git(repo, ["worktree", "remove", "--", lane.worktreePath]);
  expect(existsSync(lane.worktreePath)).toBe(false);
  expect(readFileSync(reverse)).toEqual(original);
});

test("configuration warning reaches the owner without creating a worktree", async () => {
  const { repo, baseSha } = await repository();
  const { store, start } = await fixture({}, (r) => {
    registerFence(r);
    registerWorktree(r);
  });
  try {
    expect((await start(repo, baseSha)).ok).toBe(true);
    await git(repo, ["config", "remote.origin.uploadpack", "fixture"]);
    const worker = new OutboxWorker(store, { id: "setup" });
    await worker.drain();
    await worker.idle();
    expect(worker.failures).toEqual([]);
    const row = store.snapshot(["tasks"]).rows[0];
    if (!row) throw new Error("No task");
    expect(row).toMatchObject({ state: "failed", reason: "agent_start" });
    expect(projectLane(row)?.lastProgress).toContain("remote.<name>.uploadpack");
    expect(existsSync(naming(repo, "example", 1).worktreePath)).toBe(false);
  } finally {
    store.close();
  }
});
