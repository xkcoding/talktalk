import { test, expect } from "bun:test";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readItem } from "../attention/records.ts";
import { acceptanceSchema } from "../dispatch/domain/done-guard.ts";
import { git, run } from "../dispatch/git.ts";
import { accept } from "./accept.ts";
import { finalPort } from "./final-port.ts";
import { finalizeSequence, type Stage } from "./finalize.ts";
import { noHooks } from "./hooks.ts";
import { journey, restartFinal } from "./journey.ts";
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

test.each(["late flight", "archive committed"])(
  "interrupted finalize sees %s",
  async (mode) => {
    const r = await journey();
    const { store, service, control } = r;
    const path = control + "/evidence";
    let hidden = false;
    function hideEvidence() {
      renameSync(path, path + "-offline");
      hidden = true;
    }
    try {
      await r.start();
      const task = r.read();
      const taskId = task.a.taskId;
      const proof = acceptanceSchema.decode(task.row.fields["acceptance"]);
      if (!proof.ok) throw Error("Missing acceptance");
      const { candidate, evidenceRef } = proof.value;
      if (mode === "late flight") {
        hideEvidence();
        const commit = store.commit.bind(store);
        // A second driver acquires the released lease before the interrupt is serialized.
        store.commit = async (command, handler) => {
          if (command.name === "finalize.interrupted") {
            await finalizeSequence(
              store,
              {
                taskId,
                evidenceRef,
                name: "final:" + task.place.gitCommonDir,
                tip: candidate.headSha,
                target: candidate.targetSha,
                preconditions: [],
              },
              {
                check: async () => true,
                run: async () => ({ status: "ok" }),
                probe: async () => undefined,
              },
              () => {
                throw Error("worker lost");
              },
            ).catch((error: unknown) => {
              if (!(error instanceof Error && error.message === "worker lost")) throw error;
            });
          }
          return commit(command, handler);
        };
      } else {
        store.onCommitted(() => {
          if (
            !hidden &&
            store.outbox.rows().some((row) => row.status === "done" && row.serialKey?.endsWith(":archive"))
          )
            hideEvidence();
        });
      }
      service.start(taskId);
      await service.idle();
      if (mode === "late flight")
        expect(store.outbox.inFlight().map((row) => row.type)).toEqual(["verification.final"]);
      else expect(await r.git.head()).not.toBe(candidate.headSha);
      expect(r.read().a.state).toBe("outcome_unknown");
      expect(r.read().a.reason).toBe("verify_unclear");
      expect(r.read().row.fields["acceptance"]).toEqual(task.row.fields["acceptance"]);
      expect(
        store
          .snapshot(["attention"])
          .records.map(readItem)
          .find((i) => i.state === "open")?.kind,
      ).toBe("unknown_outcome");
      expect(await r.git.remoteTip()).toBeUndefined();
      expect(r.fake.calls).toHaveLength(0);
    } finally {
      if (hidden) renameSync(path + "-offline", path);
      r.close();
    }
  },
  30000,
);

test("driver forwards both boundaries in finalize order", async () => {
  const r = await journey();
  const seen: string[] = [];
  r.options.hooks = { ...noHooks, finalStep: (step, when) => seen.push(step + " " + when) };
  try {
    await r.start();
    await r.drain();
    expect(seen).toEqual(
      ["work", "archive", "target", "push", "pr"].flatMap((step) => [step + " before", step + " after"]),
    );
  } finally {
    r.close();
  }
}, 30000);

test("an inconclusive archive blocks both probes and preserves the lane", async () => {
  const r = await restartFinal("archive", true);
  try {
    const row = r.restored.outbox.inFlight().find((x) => x.type === "verification.final")!;
    const probe = () => r.restored.registry.effect(row.type)?.probe?.run({ ...row, attempt: row.attempts });
    const tip = await r.git.head();
    const task = r.read()!;
    const proof = acceptanceSchema.decode(task.row.fields["acceptance"]);
    if (!proof.ok) throw Error("Missing acceptance");
    const recorded: Stage = {
      step: "archive",
      taskId: task.a.taskId,
      evidenceRef: proof.value.evidenceRef,
      tip,
      archive: tip,
      target: proof.value.candidate.targetSha,
    };
    const port = finalPort(r.restored, task.place, r.options);
    expect(await port.probe(recorded)).toBeUndefined();
    expect(await probe()).toEqual({ kind: "not_confirmed" });
    await r.resume();
    expect(r.read()?.a).toMatchObject({ state: "outcome_unknown", reason: "archive_unconfirmed" });
    expect(r.read()?.row.fields["unconfirmedStep"]).toBe("archive");
    expect(r.restored.snapshot(["attention"]).records.map(readItem)).toContainEqual(
      expect.objectContaining({ kind: "unknown_outcome", state: "open" }),
    );
    r.options.hooks.archiveProbeInconclusive = () => false;
    expect(await port.probe(recorded)).toEqual({ status: "ok" });
    expect(await probe()).toEqual({ kind: "confirmed" });
    r.driver.recover();
    await r.driver.idle();
    expect(r.runs).toEqual(["work", "archive"]);
    expect(existsSync(r.read()!.place.worktreePath)).toBe(true);
    expect(await r.git.branchTip()).toBe(tip);
    expect(await r.git.remoteTip()).toBeUndefined();
    expect(r.fake.calls).toHaveLength(0);
  } finally {
    r.restored.close();
  }
}, 30000);
