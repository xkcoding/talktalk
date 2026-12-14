import { expect } from "bun:test";

import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { registerSampling, trigger } from "./quiescence.ts";
import { current, update } from "./rows.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

export async function writingRace() {
  const { repo, baseSha } = await repository();
  const { a, read, command, registry, ports, store } = await active(undefined, repo);
  const worker = new OutboxWorker(store, { id: "test" });
  try {
    const fields = read()?.fields;
    expect((await createTree({ ...fields, repo, baseSha })).kind).toBe("completed");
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
    const early = verified;
    await step();
    expect(verified).toBe(1);
    return early;
  } finally {
    worker.stop();
    store.close();
  }
}
