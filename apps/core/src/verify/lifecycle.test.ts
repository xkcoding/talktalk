import { test, expect } from "bun:test";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readItem } from "../attention/records.ts";
import { git, run } from "../dispatch/git.ts";
import { accept } from "./accept.ts";
import { journey } from "./journey.ts";
import { observePullRequests } from "./observe.ts";
test("accepted task runs actual work, archive, target, push and PR once", async () => {
  const r = await journey();
  try {
    await r.start();
    await r.drain();
    expect(r.read().a.state).toBe("awaiting_merge");
    expect(r.read().row.fields["pushedSha"]).toBe(await r.git.remoteTip());
    r.service.recover();
    await r.service.idle();
    expect(r.fake.calls.filter((args) => args[1] === "create")).toHaveLength(1);
    expect(
      r.store.outbox
        .rows()
        .filter((row) => row.type === "verification.final")
        .map((row) => row.status),
    ).toEqual(Array(5).fill("done"));
  } finally {
    r.close();
  }
}, 30000);
test("new work between accept and finalize triggers re-verification", async () => {
  const r = await journey();
  try {
    await r.start();
    writeFileSync(join(r.read().place.worktreePath, "later"), "new work");
    await r.drain();
    expect(r.read().a.state).toBe("verifying");
    expect(await r.git.remoteTip()).toBeUndefined();
    expect(r.fake.calls).toHaveLength(0);
  } finally {
    r.close();
  }
}, 30000);

test("target movement carries original owner authorization under a rule through cleanup", async () => {
  const r = await journey();
  const monitor = observePullRequests(r.store, () => r.options.gh, r.service.start);
  try {
    await r.start();
    const original = r.read().row.fields["acceptance"];
    const { repo } = r.read().place;
    writeFileSync(join(repo, "upstream"), "change");
    await git(repo, ["add", "upstream"]);
    await git(repo, ["commit", "-m", "test: move target"]);
    expect((await run(repo + ".git", ["git", "fetch", repo, "refs/heads/main:refs/heads/main"])).ok).toBe(true);
    await r.drain();
    expect(r.read().row.fields["acceptance"]).toMatchObject({ by: "rule:verification.target-moved", original });
    expect(r.read().a.state).toBe("awaiting_merge");
    const tip = await r.git.head();
    r.options.gh = async () =>
      JSON.stringify({
        ...r.fake.pr,
        state: "MERGED",
        headRefOid: tip,
        mergeCommit: { oid: tip },
        statusCheckRollup: [],
      });
    r.options.stopLane = async () => {};
    await monitor.refresh(r.msg.attempt.taskId);
    await r.service.idle();
    expect(r.read().a.state).toBe("done");
  } finally {
    monitor.stop();
    r.close();
  }
}, 30000);

test.each(["drive", "check"])(
  "transient %s error preserves acceptance and offers a safe retry",
  async (mode) => {
    const r = await journey();
    try {
      await r.start();
      const before = r.read();
      const path = mode === "drive" ? before.place.repo : r.control + "/evidence";
      renameSync(path, path + "-offline");
      try {
        await r.drain();
      } finally {
        renameSync(path + "-offline", path);
      }
      expect(r.read().a.state).toBe("awaiting_review");
      expect(r.read().row.fields["acceptance"]).toEqual(before.row.fields["acceptance"]);
      const item = r.store
        .snapshot(["attention"])
        .records.map(readItem)
        .find((i) => i.state === "open");
      expect(item?.context.text).toContain("重试");
      expect(r.fake.calls).toHaveLength(0);
      const digest = r.store.snapshot(["verification"]).records[0]?.fields["digest"];
      if (typeof digest !== "string") throw Error("Missing digest");
      const retry = await r.store.commit(
        r.command("task.accept"),
        accept({ taskId: before.a.taskId, candidateSha: r.msg.candidate.candidateSha, confirmedItemIds: [] }, digest),
      );
      expect(retry.ok).toBe(true);
      await r.drain();
      expect(r.read().a.state).toBe("awaiting_merge");
      expect(r.fake.calls.filter((args) => args[1] === "create")).toHaveLength(1);
    } finally {
      r.close();
    }
  },
  30000,
);

test("an existing closed lane PR blocks for owner input without a new PR", async () => {
  const r = await journey();
  try {
    r.fake.items.push({ ...r.fake.pr, state: "CLOSED" });
    await r.start();
    await r.drain();
    expect(r.read().a).toMatchObject({ state: "blocked", reason: "owner_input" });
    expect(r.read().row.fields["finalizeBlock"]).toBe("pr_closed");
    const open = r.store
      .snapshot(["attention"])
      .records.map(readItem)
      .find((i) => i.state === "open");
    expect(open?.context.text).toContain("已关闭");
    expect(r.fake.calls.map((args) => args[1])).toEqual(["list"]);
  } finally {
    r.close();
  }
}, 30000);
