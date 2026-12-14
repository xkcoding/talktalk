import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { git, run } from "../dispatch/git.ts";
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
