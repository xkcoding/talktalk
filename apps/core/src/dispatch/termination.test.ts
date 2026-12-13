import { test, expect } from "bun:test";
import { existsSync } from "node:fs";

import { OutboxWorker } from "../store/worker.ts";
import { active } from "./active-fixture.ts";
import { naming } from "./dispatch-txn.ts";
import { move } from "./domain/task-machine.ts";
import { git, run } from "./git.ts";
import { current, update } from "./rows.ts";
import { discard, registerTermination, openLane } from "./termination.ts";
import { repository } from "./testing.ts";
import { createTree } from "./worktree.ts";

test.each([true, false])(
  "INV-FINAL-001 terminal keeps tree until owner discard, identity intact %j",
  async (intact) => {
    const { repo, baseSha } = await repository();
    const place = naming(repo, "example", 1);
    expect((await createTree({ ...place, repo, baseSha })).kind).toBe("completed");
    const { store, registry, a, command, read } = await active(undefined, repo);
    const events: string[] = [];
    registerTermination(registry, {
      terminal: ["/usr/bin/true"],
      alive: () => false,
      release: (id) => events.push(id),
      endpoint: { connected: () => false, onEvent: () => () => {}, send: () => false },
    });
    const worker = new OutboxWorker(store, { id: "w" });
    try {
      const drop = () => store.commit(command("task.discard"), discard(a.taskId));
      expect(await drop()).toMatchObject({ ok: false, error: { details: { reason: "not_terminal" } } });
      await store.commit(command("fixture"), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t) throw new Error("missing");
        return { result: {}, ...update(t, move(t.a, "failed", "tests"), "fixture", { treeReady: true }) };
      });
      expect((await store.commit(command("task.openLane"), openLane(a.taskId))).ok).toBe(true);
      worker.start();
      await worker.idle();
      expect(store.outbox.rows().find((r) => r.type === "dispatch.openLane")?.status).toBe("done");
      expect(events).toEqual([a.laneId]);
      expect(existsSync(place.worktreePath)).toBe(true);
      if (!intact) await git(place, ["checkout", "--detach"]);
      expect((await drop()).ok).toBe(true);
      await worker.idle();
      expect(read()).toMatchObject({ state: "failed", fields: { discarded: intact } });
      expect(existsSync(place.worktreePath)).toBe(!intact);
      expect((await run(repo, ["git", "show-ref", "--verify", "refs/heads/" + place.branch])).ok).toBe(!intact);
    } finally {
      worker.stop();
      store.close();
    }
  },
);
