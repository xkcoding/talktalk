import type { EvidenceId } from "@talktalk/protocol";

import { digest } from "../dispatch/digest.ts";
import { sameCandidate, type Candidate, type Evidence } from "../dispatch/domain/done-guard.ts";
import type { Location } from "../dispatch/rows.ts";
import { safeGit } from "./git-safe.ts";
import { directories } from "./inputs.ts";

type Recheck = { candidate: Candidate; evidenceRef: EvidenceId; outcome: Evidence["outcome"]; flags: string[] };
export async function targetMoved<T extends Recheck>(
  lane: Location,
  root: string,
  archiveTip: string,
  targetSha: string,
  confirmed: readonly string[],
  verify: (candidate: Candidate) => Promise<T>,
) {
  const git = safeGit(lane);
  const target = await git.fetch("target");
  if ((await git.head()) !== archiveTip || (await git.status())) throw Error("Changed lane");
  if (target === targetSha) return { status: "ready" as const, tip: archiveTip, target };
  const workspace = await directories(lane, root).checkout(target);
  let tip: string;
  try {
    const merged = await git.merge(workspace.dir, archiveTip, target);
    if (!merged.ok) {
      if (!merged.interrupted && /^[a-f0-9]{40}\n/.test(merged.bytes.toString()))
        return { status: "merge_conflict" as const, target };
      throw Error("Merge unavailable");
    }
    tip = await git.commitTree(merged.bytes.toString().trim(), [archiveTip, target], "chore: integrate updated target");
  } finally {
    await workspace.dispose();
  }
  if (await git.status()) throw Error("Changed lane");
  await git.advance(archiveTip, tip, true);
  const actual = await digest(lane);
  if (actual.headSha !== tip || (await git.status())) throw Error("Merge checkout changed");
  const candidate = { ...actual, candidateSha: tip, targetSha: target };
  const evidence = await verify(candidate);
  if (!sameCandidate(evidence.candidate, candidate)) throw Error("Wrong merge binding");
  const status =
    evidence.outcome === "code_fail"
      ? "reverifyFailed"
      : evidence.outcome === "unclear"
        ? "verify_unclear"
        : evidence.outcome !== "pass" || evidence.flags.some((id) => !confirmed.includes(id))
          ? "awaiting_review"
          : "ready";
  return { status, tip, target, evidence } as const;
}
