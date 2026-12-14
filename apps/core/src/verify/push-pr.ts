import { fields, s } from "@talktalk/protocol";

import { run } from "../dispatch/git.ts";
import type { Location } from "../dispatch/rows.ts";
import type { Redactor } from "../secrets/redaction.ts";
import { safeGit } from "./git-safe.ts";

export type Gh = (args: string[]) => Promise<string>;
function github(lane: Location): Gh {
  return async (args) => {
    const url = await safeGit(lane).origin();
    const repo = /^(?:(?:ssh:\/\/)?git@github\.com[:/]|https:\/\/github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
      url,
    )?.[1];
    if (!repo) throw Error("Unsupported remote");
    const result = await run(lane.repo, ["gh", ...args], {
      GH_REPO: repo,
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      GH_PAGER: "cat",
    });
    if (!result.ok) throw Error("GitHub operation failed");
    return result.bytes.toString();
  };
}
export async function preflight(step: "remote" | "login" | "base", lane: Location): Promise<boolean> {
  const git = safeGit(lane);
  if (step === "login") {
    await github(lane)(["auth", "status", "--hostname", "github.com"]);
    return true;
  }
  if (step === "remote") {
    await git.remoteTip();
    return true;
  }
  return !!(await git.remoteTarget());
}

export type Publication = {
  tip: string;
  candidateSha: string;
  targetSha: string;
  digest: string;
  summary: string;
  agent: string;
  model: string;
  draft?: boolean;
  prNumber?: number;
};
function prBody(lane: Location, info: Publication, redactor: Redactor) {
  return redactor.text(
    [
      "OpenSpec " + lane.changeId,
      "Candidate " + info.candidateSha,
      "Target " + info.targetSha,
      "Head " + info.tip,
      "Evidence " + info.digest,
      info.summary,
      "Agent " + info.agent,
      "Model " + info.model,
    ].join("\n\n"),
  );
}

export async function probePush(lane: Location, tip: string) {
  return (await safeGit(lane).remoteTip()) === tip;
}
export async function push(lane: Location, info: Publication) {
  const git = safeGit(lane);
  if ((await git.head()) !== info.tip || (await git.status())) return "changed";
  if ((await git.remoteTarget()) !== info.targetSha) return "target_moved";
  const remote = await git.remoteTip();
  if (remote === info.tip) return "confirmed";
  if (remote) {
    const fetched = await git.fetch("lane");
    if (fetched !== remote || !(await git.reachable(remote, info.tip))) return "remote_diverged";
  }
  try {
    await git.push(info.tip);
  } catch {
    /* Only the remote fact confirms a write. */
  }
  return (await probePush(lane, info.tip)) ? "confirmed" : "unknown";
}
const prs = s.array(
  s.object({
    number: s.int({ min: 1 }),
    state: s.string({ max: 32 }),
    headRefOid: fields.sha,
    headRefName: s.string({ max: 255 }),
    baseRefName: s.string({ max: 255 }),
    isCrossRepository: s.boolean(),
  }),
  { max: 100 },
);
async function list(lane: Location, gh: Gh) {
  const raw = await gh([
    "pr",
    "list",
    "--state",
    "all",
    "--head",
    lane.branch,
    "--json",
    "number,state,headRefOid,headRefName,baseRefName,isCrossRepository",
    "--limit",
    "100",
  ]);
  const decoded = prs.decode(JSON.parse(raw));
  if (!decoded.ok) throw Error("Unconfirmed PR query");
  return decoded.value;
}
function matching(lane: Location, info: Publication, items: Awaited<ReturnType<typeof list>>) {
  const [one] = items;
  return items.length === 1 &&
    one &&
    !one.isCrossRepository &&
    one.state === "OPEN" &&
    one.headRefName === lane.branch &&
    one.headRefOid === info.tip &&
    one.baseRefName === lane.targetBranch &&
    (!info.prNumber || one.number === info.prNumber)
    ? one.number
    : undefined;
}
export async function probePr(lane: Location, info: Publication, gh: Gh) {
  return matching(lane, info, await list(lane, gh));
}
export async function pullRequest(lane: Location, info: Publication, gh: Gh, redactor: Redactor) {
  if (!(await probePush(lane, info.tip))) return undefined;
  const existing = await list(lane, gh);
  const [prior] = existing;
  if (
    existing.length === 1 &&
    prior?.state === "CLOSED" &&
    prior.headRefName === lane.branch &&
    !prior.isCrossRepository &&
    (!info.prNumber || info.prNumber === prior.number)
  )
    return { closed: prior.number };
  const number = matching(lane, info, existing);
  if (existing.length || info.prNumber) {
    if (!number) return undefined;
    if (!info.prNumber) return number;
  }
  const body = prBody(lane, info, redactor);
  const args = number
    ? ["pr", "edit", String(number), "--body", body]
    : [
        "pr",
        "create",
        "--base",
        lane.targetBranch,
        "--head",
        lane.branch,
        "--title",
        lane.changeId,
        "--body",
        body,
        ...(info.draft ? ["--draft"] : []),
      ];
  try {
    await gh(args);
  } catch {
    /* Probe once, never repeat the write. */
  }
  return probePr(lane, info, gh);
}
