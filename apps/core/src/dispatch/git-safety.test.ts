import { test, expect } from "bun:test";
import { readFileSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { systemPorts } from "../kernel/ports.ts";
import { naming } from "./dispatch-txn.ts";
import { git, run } from "./git.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test.each(["alternates", "alternate pipe", "loose object", "branch", "packed refs", "symlink", "object directory"])(
  "INV-DISPATCH-012 reject unsafe Git storage before running a command: %s",
  async (mode) => {
    const { repo, baseSha } = await repository();
    const lane = naming(repo, "example", 1);
    expect((await createTree({ ...lane, repo, baseSha })).kind).toBe("completed");
    const path = join(
      lane.gitCommonDir,
      mode.startsWith("alternate")
        ? "objects/info/alternates"
        : mode === "branch"
          ? "refs/heads/" + lane.branch
          : mode === "packed refs"
            ? "packed-refs"
            : "objects/aa/" + "b".repeat(38),
    );
    mkdirSync(dirname(path), { recursive: true });
    if (mode === "branch") unlinkSync(path);
    if (mode === "alternates") writeFileSync(path, repo + "\n");
    else if (mode === "symlink") symlinkSync(join(repo, "absent"), path);
    else if (mode === "object directory") mkdirSync(path);
    else expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
    // This command needs no objects or refs, so the red test itself cannot hang.
    for (const root of [lane, repo])
      expect(await git(root, ["--version"]).catch((error: unknown) => error)).toMatchObject({
        message: mode.startsWith("alternate") ? expect.stringContaining("对象库") : "Unsafe Git storage",
      });
  },
  30000,
);

test("INV-DISPATCH-012 an asynchronous child that exceeds its deadline fails closed", async () => {
  const { repo } = await repository();
  const pending = run(repo, [process.execPath, "-e", "console.log('finished')"], {}, undefined, 1);
  expect(pending).toBeInstanceOf(Promise);
  const result = await pending;
  expect(result.interrupted).toBe(true);
  expect(result.ok).toBe(false);
  expect(result.output).toBe("");
});

test("INV-DISPATCH-012 refuse a split index with a FIFO shared index", async () => {
  const { repo, baseSha } = await repository();
  const lane = naming(repo, "example", 1);
  expect((await createTree({ ...lane, repo, baseSha })).kind).toBe("completed");
  expect((await run(lane.worktreePath, ["git", "update-index", "--split-index"])).ok).toBe(true);
  const name = readdirSync(lane.worktreeAdminDir).find((f) => f.startsWith("sharedindex."));
  if (!name) throw new Error("missing shared index");
  const file = join(lane.worktreeAdminDir, name);
  unlinkSync(file);
  expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
  const result = await git(lane, ["ls-files"]).catch((error: unknown) => error);
  expect(result).toMatchObject({ message: "Unsafe Git split index" });
}, 15000);
test("INV-DISPATCH-012 disable split-index creation for core Git", async () => {
  const { repo } = await repository();
  await git(repo, ["config", "core.splitIndex", "true"]);
  expect((await git(repo, ["config", "--get", "core.splitIndex"])).toString().trim()).toBe("false");
});

test("INV-DISPATCH-012 a helper holding both Git pipes cannot extend the process group deadline", async () => {
  const { repo } = await repository();
  const { clock } = systemPorts();
  const start = clock.monotonicMs();
  const result = await run(
    repo,
    ["/bin/sh", "-c", "/bin/sleep 2 & echo $! > child.pid; echo partial; wait"],
    {},
    undefined,
    300,
  );
  const elapsed = clock.monotonicMs() - start;
  expect(elapsed).toBeLessThan(1500);
  expect(result).toMatchObject({ ok: false, interrupted: true, output: "" });
  const pid = Number(readFileSync(join(repo, "child.pid"), "utf8"));
  expect(pid).toBeGreaterThan(1);
  const child = Bun.spawn(["/bin/ps", "-o", "state=", "-p", String(pid)], { stdout: "pipe" });
  const state = (await new Response(child.stdout).text()).trim();
  await child.exited;
  expect(state === "" || state.startsWith("Z")).toBe(true);
});

test("INV-DISPATCH-012 timer ticks while Git waits on a FIFO", async () => {
  const { repo } = await repository();
  const fifo = join(repo, "config.pipe");
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  const { scheduler } = systemPorts();
  let ticks = 0;
  const tick = () => {
    ticks++;
    cancel = scheduler.after(20, tick);
  };
  let cancel = scheduler.after(20, tick);
  try {
    const result = await run(repo, ["git", "config", "--file", fifo, "--list"], {}, undefined, 400);
    expect(result.interrupted).toBe(true);
    expect(ticks).toBeGreaterThanOrEqual(3);
  } finally {
    cancel();
  }
});
