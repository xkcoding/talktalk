import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import {
  fields,
  errorFrom,
  type DetailReason,
  type RepoId,
  type AgentInstanceId,
  type TemplateId,
  type ProtocolError,
} from "@talktalk/protocol";

import type { Template } from "../authz/templates/model.ts";
import { templateInSnapshot, templateInTransaction, TEMPLATES_TOPIC } from "../authz/templates/store.ts";
import type { Redactor } from "../secrets/redaction.ts";
import type { ReadContext, RecordRow, Snapshot, StateRow } from "../store/types.ts";
import { gitOperation, gitFailure, alternatesState, alternatesWarning } from "./git-identity.ts";
import { git, run } from "./git.ts";

export type Request = { repoId: RepoId; changeId: string; instanceId: AgentInstanceId; templateId?: TemplateId };
export type Base = { alternatesDigest?: string; baseSha: string; targetBranch: string; validateDigest: string };
type Refusal = { reject: ProtocolError };
function refuse(reason: DetailReason<"gate_refused">, details: Record<string, string>): Refusal {
  return { reject: errorFrom("gate_refused", "Dispatch refused: " + reason, { details: { reason, ...details } }) };
}

export function conflict(rows: readonly StateRow[], repoId: unknown, changeId: string, own?: string) {
  const active = rows.find(
    (r) =>
      r.entity === "task" &&
      r.id !== own &&
      r.fields["repoId"] === repoId &&
      r.fields["changeId"] === changeId &&
      !["cancelled", "done", "failed"].includes(r.state),
  );
  return active ? refuse("active_lane_exists", { taskId: active.id }) : undefined;
}
function eligibility(req: Request, rows: readonly StateRow[], template: Template | undefined, own?: string) {
  const duplicate = conflict(rows, req.repoId, req.changeId, own);
  if (duplicate) return duplicate;
  const agent = rows.find((r) => r.entity === "agent" && r.id === req.instanceId);
  const opted =
    agent?.state === "untested" &&
    typeof agent.fields["detectedVersion"] === "string" &&
    agent.fields["detectedVersion"].length > 0 &&
    agent.fields["detectedVersion"] === agent.fields["optedInVersion"];
  if (agent?.state !== "ready" && !opted)
    return refuse("instance_not_ready", { state: agent?.state ?? "not_installed", instanceId: req.instanceId });
  if (!template || (req.templateId && template.id !== req.templateId))
    return refuse("template_missing", { templateId: req.templateId ?? req.repoId + ":change" });
  for (const { credentialId } of template.scope.secrets) {
    if (!rows.some((r) => r.entity === "credential" && r.id === credentialId && r.state === "valid"))
      return refuse("credential_unavailable", { credentialId });
  }
  return { template };
}

export function recheck(ctx: ReadContext, req: Request, own?: string) {
  const lookup = templateInTransaction(ctx, req.repoId, "change");
  return eligibility(
    req,
    [...ctx.list("task"), ...ctx.list("agent"), ...ctx.list("credential")],
    lookup.ok ? lookup.template : undefined,
    own,
  );
}

export const gateTopics = ["dispatch", "tasks", "agents", "credentials", TEMPLATES_TOPIC];
export function checkSnapshot(snapshot: Snapshot, req: Request, own?: string) {
  const lookup = templateInSnapshot(snapshot, req.repoId, "change");
  return eligibility(req, snapshot.rows, lookup.ok ? lookup.template : undefined, own);
}

// Each attempt retains the owner-validated repository state across terminal
// transitions and retries. Absence in the first record pins absence too.
export function checkAlternates(
  records: readonly RecordRow[],
  repo: string,
  repoId: RepoId | undefined,
  digest: string | undefined,
) {
  const changed = records.some(
    (r) =>
      r.kind === "dispatch.attempt" &&
      (r.fields["repo"] === repo || (repoId !== undefined && r.fields["repoId"] === repoId)) &&
      r.fields["alternatesDigest"] !== digest,
  );
  return changed ? refuse("change_invalid", { output: alternatesWarning }) : undefined;
}

// Materialise blobs, never checkout filters, links or hooks. The validator cannot see a
// different revision even if the primary checkout is edited while validation runs.
export const validateBase = gitOperation(validateCommit);
async function validateCommit(
  pathToRepo: string,
  id: string,
  targetBranch: string,
  redactor: Redactor,
  retry = false,
  records: readonly RecordRow[] = [],
  repoId?: RepoId,
): Promise<{ base: Base } | Refusal> {
  if (!fields.changeId.decode(id).ok) return refuse("change_invalid", { output: "Invalid change id" });
  const path = "openspec/changes/" + id;
  const temp = mkdtempSync(join(tmpdir(), "dispatch-spec-"));
  try {
    const alternatesDigest = alternatesState(join(pathToRepo, ".git"));
    const changed = checkAlternates(records, pathToRepo, repoId, alternatesDigest);
    if (changed) return changed;
    const repo = { worktreePath: pathToRepo, ...(alternatesDigest ? { alternatesDigest } : {}) };
    await git(repo, ["check-ref-format", "refs/heads/" + targetBranch]);
    const baseSha = (
      await git(repo, ["rev-parse", "--verify", retry ? "refs/heads/" + targetBranch + "^{commit}" : "HEAD^{commit}"])
    )
      .toString()
      .trim();
    const dirty = async () =>
      (await git(repo, ["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignored", "--", path])).length >
      0;
    if (await dirty()) return refuse("change_uncommitted", { changeId: id });
    const entries = (
      await git(repo, [
        "ls-tree",
        "-rz",
        baseSha,
        "--",
        path,
        "openspec/specs",
        "openspec/config.yaml",
        "openspec/schemas",
      ])
    )
      .toString()
      .split("\0")
      .filter(Boolean);
    const hash = new Bun.CryptoHasher("sha256");
    let found = false;
    for (const entry of entries) {
      const [, oid, file] = /^100(?:644|755) blob ([a-f0-9]{40})\t(openspec\/.+)$/.exec(entry) ?? [];
      if (!oid || !file || file.split("/").includes("..")) throw new Error("Invalid blob");
      found ||= file.startsWith(path + "/");
      hash.update(entry + "\0");
      const dest = join(temp, file);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, await git(repo, ["cat-file", "blob", oid]), { flag: "wx" });
    }
    if (!found) return refuse("change_invalid", { output: "Change missing at base" });
    const result = await run(temp, ["openspec", "validate", id, "--strict"], { HOME: temp, OPENSPEC_TELEMETRY: "0" });
    if (!result.ok) return refuse("change_invalid", { output: redactor.text(result.output).slice(0, 4000) });
    if (await dirty()) return refuse("change_uncommitted", { changeId: id });
    return {
      base: {
        ...(alternatesDigest ? { alternatesDigest } : {}),
        baseSha,
        targetBranch,
        validateDigest: "sha256:" + hash.digest("hex"),
      },
    };
  } catch (error) {
    return refuse("change_invalid", { output: gitFailure(error, "Cannot read or validate committed change") });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
