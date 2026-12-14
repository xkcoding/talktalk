import { existsSync } from "node:fs";

import type { EvidenceId, TaskId } from "@talktalk/protocol";

import { digest as readDigest } from "../dispatch/digest.ts";
import type { Candidate } from "../dispatch/domain/done-guard.ts";
import type { Location } from "../dispatch/rows.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { Store } from "../store/store.ts";
import { sealIndex } from "./accept.ts";
import { archive, probeArchive, workCommit } from "./archive.ts";
import { evidenceFiles, sha256 } from "./evidence.ts";
import type { Fact, FinalPort, Stage } from "./finalize.ts";
import { safeGit } from "./git-safe.ts";
import { hooksFor, type VerifyHooks } from "./hooks.ts";
import { internal } from "./lock.ts";
import { observe } from "./observe.ts";
import type { verificationService } from "./orchestrator.ts";
import { probePr, probePush, pullRequest, push, type Gh } from "./push-pr.ts";
import { targetMoved } from "./target-moved.ts";

export type FinalOptions = {
  hooks?: VerifyHooks;
  control: string;
  root: string;
  redactor: Redactor;
  agent: string;
  model: string;
  gh: Gh;
  draft?: boolean;
  reverify: (candidate: Candidate) => ReturnType<ReturnType<typeof verificationService>["execute"]>;
  stopLane: (taskId: TaskId) => Promise<void>;
};
export function indexFor(store: Store, id: EvidenceId, taskId: TaskId) {
  const index = sealIndex.decode(
    store.snapshot(["verification"]).records.find((r) => r.kind === "evidence.bundle" && r.id === id)?.fields,
  );
  if (!index.ok || index.value.taskId !== taskId || index.value.evidenceRef !== id) throw Error("Missing evidence");
  return index.value;
}

export function finalPort(store: Store, lane: Location, options: FinalOptions): FinalPort {
  const git = safeGit(lane);
  const { redactor, control, root, gh } = options;
  const files = evidenceFiles(control, redactor);
  function binding(stage: Stage) {
    const index = indexFor(store, stage.mergeRef ?? stage.evidenceRef, stage.taskId);
    files.read(index, index.candidate);
    return index;
  }
  function publication(stage: Stage) {
    const { candidate, digest, flags, unchecked } = binding(stage);
    return {
      candidateSha: candidate.candidateSha,
      targetSha: stage.target,
      tip: stage.tip,
      digest,
      summary: "Review items " + unchecked.length + ", flags " + flags.length,
      agent: options.agent,
      model: options.model,
      draft: options.draft ?? false,
      ...(stage.pr ? { prNumber: stage.pr } : {}),
    };
  }
  async function probe(stage: Stage): Promise<Fact | undefined> {
    const { step, tip } = stage;
    const index = binding(stage);
    if (step === "cleanup") {
      if (!stage.pr || existsSync(lane.worktreePath) || (await git.branchExists())) return undefined;
      const fact = await observe(gh, stage.pr);
      return fact.state === "merged" && fact.merge && fact.head === tip ? { status: "ok" } : undefined;
    }
    if (step === "work") {
      const head = await git.head();
      if (
        (head === index.candidate.headSha || (await git.parent(head)) === index.candidate.headSha) &&
        (await git.tree(head)) === (await git.tree(index.candidate.candidateSha)) &&
        !(await git.status())
      )
        return { status: "ok", tip: head };
    }
    if (step === "archive") {
      if (hooksFor(options).archiveProbeInconclusive()) return undefined;
      if (stage.archive && (await git.reachable(stage.archive, tip))) return { status: "ok" };
      const result = await probeArchive(lane, tip);
      return { status: "ok", tip: result.tip, archive: result.tip };
    }
    if (
      step === "target" &&
      (await git.remoteTarget()) === stage.target &&
      (await git.head()) === tip &&
      !(await git.status())
    )
      return { status: "ok" };
    if (step === "push" && (await probePush(lane, tip))) return { status: "ok" };
    if (step === "pr") {
      const pr = await probePr(lane, publication(stage), gh);
      if (pr) return { status: "ok", pr };
    }
    return undefined;
  }
  return {
    probe,
    async check(stage) {
      const index = binding(stage);
      if (stage.step === "cleanup") return true;
      const expected = stage.step === "work" ? index.candidate : { headSha: stage.tip, dirtyDigest: sha256(stage.tip) };
      const current = await readDigest(lane);
      return expected.headSha === current.headSha && expected.dirtyDigest === current.dirtyDigest;
    },
    async run(stage) {
      const index = binding(stage);
      const { step, tip } = stage;
      switch (step) {
        case "work":
          return { status: "ok", tip: await workCommit(lane, index.candidate) };
        case "archive": {
          if (stage.archive)
            return (await git.reachable(stage.archive, tip)) ? { status: "ok" } : { status: "archive_unconfirmed" };
          const result = await archive(lane, tip, redactor);
          files.append(index, "archive", result);
          return result.ok ? { status: "ok", tip: result.tip, archive: result.tip } : { status: "archive_unconfirmed" };
        }
        case "target": {
          const result = await targetMoved(lane, root, tip, stage.target, index.flags, async (candidate) => {
            const sealed = await options.reverify(candidate);
            const recorded = await store.commit(internal(store, "verification.merge"), () => ({
              result: {},
              records: [sealed.record],
            }));
            if (!recorded.ok) throw Error(recorded.error.code);
            return { ...sealed.report, flags: sealed.flags.map((f) => f.id) };
          });
          if (result.status === "merge_conflict") return { status: result.status };
          const merged = "evidence" in result ? result.evidence : undefined;
          return {
            status: result.status === "ready" ? "ok" : result.status,
            tip: result.tip,
            target: result.target,
            ...(merged ? { mergeRef: merged.evidenceRef } : {}),
          };
        }
        case "push": {
          const status = await push(lane, publication(stage));
          return { status: status === "confirmed" ? "ok" : status === "target_moved" ? "changed" : status };
        }
        case "pr": {
          const pr = await pullRequest(lane, publication(stage), gh, redactor);
          if (typeof pr === "object") return { status: "pr_closed", pr: pr.closed };
          if (pr) files.append(index, "pr", { pr, tip });
          return pr ? { status: "ok", pr } : { status: "unknown" };
        }
        case "cleanup": {
          if (!stage.pr) return { status: "unknown" };
          const fact = await observe(gh, stage.pr);
          if (fact.state !== "merged" || !fact.merge || fact.head !== tip) return { status: "unknown" };
          const extra = async (): Promise<Fact | undefined> => {
            if ((await git.head()) !== tip || (await git.branchTip()) !== tip) return { status: "unpushed" };
            if (await git.status()) return { status: "extra_work" };
            return undefined;
          };
          const before = await extra();
          if (before) return before;
          await options.stopLane(stage.taskId);
          const after = await extra();
          if (after) return after;
          await git.removeMerged(tip, fact);
          return { status: "ok" };
        }
        default:
          throw Error("Unexpected step");
      }
    },
  };
}
