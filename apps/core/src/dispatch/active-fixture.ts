import { move } from "./domain/task-machine.ts";
import { fixture } from "./fixture.ts";
import { current, decodeTask, update } from "./rows.ts";
import { registerFence } from "./worktree.ts";

export async function active(policy?: Parameters<typeof fixture>[2], repo?: string) {
  const f = await fixture({}, registerFence, policy);
  await f.start(repo);
  const task = decodeTask(f.store.snapshot(["tasks"]).rows[0]);
  if (!task) throw new Error("No task");
  const a = move(task.a, "running");
  const r = await f.store.commit(f.command("fixture.active"), (ctx) => {
    const t = current(ctx, a.taskId);
    if (!t) throw new Error("No attempt");
    return {
      ...update(t, a, "fixture", { connEpoch: 1, turnId: "turn1", turns: 1, turnComplete: false }),
      result: {},
      supersede: [{ serialKey: "attempt:" + a.attemptId, reason: "fixture", decider: "fixture" }],
    };
  });
  if (!r.ok) throw new Error(r.error.message);
  const origin = {
    taskId: a.taskId,
    attemptId: a.attemptId,
    generation: a.generation,
    laneId: a.laneId,
    connEpoch: 1,
    instanceId: task.place.instanceId,
  };
  const read = () => f.store.snapshot(["tasks"]).rows[0];
  return { ...f, a, origin, read };
}
