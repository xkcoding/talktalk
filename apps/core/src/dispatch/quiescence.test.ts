import { test, expect } from "bun:test";
import { writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { digest } from "./digest.ts";
import { registerSampling, trigger } from "./quiescence.ts";
import { current, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test("INV-DISPATCH-005 duplicate triggers and agent still writing", async () => {
  const { repo, baseSha } = repository();
  const { a, read, command, registry, ports, store } = await active(undefined, repo);
  const worker = new OutboxWorker(store, { id: "test" });
  try {
    const fields = read()?.fields;
    expect(createTree({ ...fields, repo, baseSha }).kind).toBe("completed");
    const path = fields?.["worktreePath"];
    if (typeof path !== "string") throw new Error("missing");
    let verified = 0;
    registerSampling(
      registry,
      () => {
        verified++;
        return {};
      },
      50,
    );
    for (const name of ["turn.completed", "tt.ready"]) {
      await store.commit(command(name), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return { result: {}, ...update(t, a, "fixture", { turnComplete: true }), ...trigger(t, "turn1") };
      });
    }
    const step = async () => {
      ports.time.advance(50);
      await store.settled();
      await worker.drain();
      await worker.idle();
      expect(worker.failures).toEqual([]);
    };
    await step();
    expect(store.outbox.rows().filter((r) => r.type === "dispatch.sample")).toHaveLength(1);
    for (const value of ["one", "two"]) {
      const child = Bun.spawn([process.execPath, "-e", 'await Bun.write("a file",process.argv[1])', value], {
        cwd: path,
        env: {},
      });
      expect(await child.exited).toBe(0);
      await step();
      expect(read()?.fields["trace"]).toBe("agent still writing");
      expect(verified).toBe(0);
    }
    await step();
    expect(verified).toBe(1);
  } finally {
    worker.stop();
    store.close();
  }
});
test("INV-DISPATCH-005 ignored bytes and symlink targets stay outside digest", () => {
  const { repo } = repository();
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  symlinkSync("ignored", join(repo, "link"));
  const before = digest(repo);
  writeFileSync(join(repo, "ignored"), "x");
  expect(digest(repo)).toEqual(before);
  writeFileSync(join(repo, "not ignored\n"), "new");
  expect(digest(repo)).not.toEqual(before);
});
