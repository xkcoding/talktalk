import { test, expect } from "bun:test";

import { readCandidate } from "../attention/candidate-records.ts";
import { readItem } from "../attention/records.ts";
import { digest } from "../dispatch/digest.ts";
import { fence } from "../dispatch/domain/task-machine.ts";
import { current, update } from "../dispatch/rows.ts";
import { SecretValue } from "../secrets/secret-value.ts";
import { accept, sendBack } from "./accept.ts";
import { ciLog } from "./ci-log.ts";
import { journey } from "./journey.ts";
import { observePullRequests } from "./observe.ts";
import { publish } from "./orchestrator.ts";

test("CI failure waits for owner send-back, second accept fast-forwards the same PR and retains archive", async () => {
  const r = await journey();
  const { store, command, git, read, redactor } = r;
  const id = read().a.taskId;
  const monitor = observePullRequests(
    store,
    () => async () =>
      JSON.stringify({ ...r.fake.pr, mergeCommit: null, statusCheckRollup: [{ name: "unit", conclusion: "FAILURE" }] }),
    r.service.start,
  );
  try {
    await r.start();
    await r.drain();
    const before = read();
    const tip = await git.head();
    expect((await store.commit(command("task.sendBack"), sendBack(id, "premature", redactor))).ok).toBe(false);
    await monitor.refresh(id);
    await monitor.refresh(id);
    expect(read().a).toMatchObject({ state: "awaiting_merge", reason: "ci_failed" });
    expect(read().row.fields["turns"]).toBe(before.row.fields["turns"]);
    const items = store
      .snapshot(["attention"])
      .records.map(readItem)
      .filter((i) => i.state === "open");
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("review");
    expect(items[0]?.context.text).toContain("unit");
    expect(
      store
        .snapshot(["notification_candidates"])
        .records.map(readCandidate)
        .filter((n) => n.state === "awaiting_merge"),
    ).toHaveLength(1);
    redactor.register(SecretValue.fromText("synthetic-private-value"));
    const log = await ciLog(
      store,
      id,
      async (args) =>
        args[1] === "list"
          ? JSON.stringify([{ databaseId: 3, headSha: tip }])
          : "x".repeat(6000) + "synthetic-private-value",
      redactor,
    );
    expect(log.length).toBe(4000);
    expect(log.endsWith("[redacted]")).toBe(true);
    expect((await store.commit(command("task.sendBack"), sendBack(id, log, redactor))).ok).toBe(true);
    expect(read().a).toMatchObject({ state: "running", fixRounds: before.a.fixRounds, laneId: before.a.laneId });
    const fixed = await git.commitTree(await git.tree(tip), [tip], "fix: repair");
    await git.advance(tip, fixed);
    const next = { ...(await digest(read().place)), candidateSha: fixed, targetSha: r.msg.candidate.targetSha };
    const complete = await store.commit(command("fixture"), (ctx) => {
      const t = current(ctx, id);
      if (!t) throw Error();
      return { result: {}, ...update(t, t.a, "fixture", { turnComplete: true, turnPending: false }) };
    });
    expect(complete.ok).toBe(true);
    await r.change(next);
    const sealed = await r.seal(0, false, next);
    const published = await store.commit(
      command("verification.result", "module:verification"),
      publish({ attempt: fence(read().a), candidate: next }, sealed, redactor),
    );
    expect(published.ok).toBe(true);
    expect(read().a.state).toBe("awaiting_review");
    const accepted = await store.commit(
      command("task.accept"),
      accept({ taskId: id, candidateSha: fixed, confirmedItemIds: [] }, sealed.ref.digest),
    );
    expect(accepted.ok).toBe(true);
    await r.drain();
    expect(read().a.state).toBe("awaiting_merge");
    expect(read().row.fields["archiveSha"]).toBe(tip);
    expect(await git.remoteTip()).toBe(fixed);
    expect(r.fake.calls.filter((a) => a[1] === "create")).toHaveLength(1);
    expect(r.fake.calls.filter((a) => a[1] === "edit")).toHaveLength(1);
  } finally {
    monitor.stop();
    r.close();
  }
}, 30000);
