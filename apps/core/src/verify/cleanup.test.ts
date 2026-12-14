import { test, expect } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readItem } from "../attention/records.ts";
import { journey } from "./journey.ts";
import { observePullRequests } from "./observe.ts";

test.each(["squash", "unconfirmed", "different-head", "uncommitted", "unpushed", "late"])(
  "INV-FINAL-001 guarded cleanup on %s",
  async (mode) => {
    const r = await journey();
    let stops = 0;
    const lane = r.read().place;
    const id = r.read().a.taskId;
    const dirty = () => writeFileSync(join(lane.worktreePath, "later"), "keep");
    let calls = 0;
    const monitor = observePullRequests(r.store, () => r.options.gh, r.service.start);
    try {
      await r.start();
      await r.drain();
      const tip = await r.git.head();
      const other = r.msg.candidate.headSha;
      expect(await r.git.reachable(tip, other)).toBe(false);
      r.options.gh = async () =>
        JSON.stringify({
          ...r.fake.pr,
          state: ++calls > 1 && mode === "unconfirmed" ? "OPEN" : "MERGED",
          mergeCommit: { oid: other },
          headRefOid: mode === "different-head" ? other : tip,
          statusCheckRollup: [],
        });
      r.options.stopLane = async () => {
        stops++;
        if (mode === "late") dirty();
      };
      if (mode === "uncommitted") dirty();
      if (mode === "unpushed")
        await r.git.advance(tip, await r.git.commitTree(await r.git.tree(tip), [tip], "fix: extra"));
      await monitor.refresh(id);
      await r.service.idle();
      expect(await r.git.remoteTip()).toBe(tip);
      if (mode === "squash") {
        expect(stops).toBe(1);
        expect(r.read().a.state).toBe("done");
        expect(existsSync(lane.worktreePath)).toBe(false);
        expect(await r.git.branchExists()).toBe(false);
      } else {
        expect(existsSync(lane.worktreePath)).toBe(true);
        expect(await r.git.branchExists()).toBe(true);
        expect(stops).toBe(mode === "late" ? 1 : 0);
        if (mode === "different-head" || mode === "unconfirmed") expect(r.read().a.state).toBe("outcome_unknown");
        else {
          expect(r.read().a.state).toBe("awaiting_review");
          const item = r.store
            .snapshot(["attention"])
            .records.map(readItem)
            .find((i) => i.state === "open");
          expect(item?.kind).toBe("review");
          expect(item?.context.text).toContain(mode === "unpushed" ? "未推送" : "未提交");
        }
      }
    } finally {
      monitor.stop();
      r.close();
    }
  },
  30000,
);
