import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { fields, s } from "@talktalk/protocol";

import type { Registry, ExecutorResult } from "../store/registry.ts";
import type { Store } from "../store/store.ts";
import type { OutboxRow, ReadContext, Writes } from "../store/types.ts";
import { move, matches, fence } from "./domain/task-machine.ts";
import { gitOperation, primary, gitFailure, alternatesWarning, laneFields, type GitRoot } from "./git-identity.ts";
import { git, tryGit } from "./git.ts";
import { current, update, workBudgetApplies, pastDeadline, type Current } from "./rows.ts";

export const fenceSchema = s.object({
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation: fields.generation,
  controlVersion: s.int({ min: 1 }),
});
export function registerFence(registry: Registry) {
  registry.registerPrecondition("attempt.current", (ctx, ref, expected) => {
    const check = fenceSchema.decode(expected),
      t = current(ctx, ref);
    const expired = t && workBudgetApplies(t) && pastDeadline(t, ctx.nowMs);
    return t && !expired && check.ok && matches(t.a, check.value)
      ? { ok: true }
      : { ok: false, detail: "stale attempt" };
  });
}

const treeSchema = s.object({
  repo: fields.absPath,
  ...laneFields,
  baseSha: fields.sha,
});
function tree(payload: unknown) {
  const decoded = treeSchema.decode(payload);
  if (!decoded.ok) throw new Error("Invalid worktree effect");
  return decoded.value;
}
const rev = async (cwd: GitRoot, ...args: string[]) => (await git(cwd, ["rev-parse", ...args])).toString().trim();
export const probeTree = gitOperation(checkTree);
async function checkTree(payload: unknown) {
  try {
    const lane = tree(payload);
    const { worktreePath: path, branch, baseSha } = lane;
    const repo = primary(lane);
    const at = (name: string) => lstatSync(join(lane.worktreeAdminDir, name), { throwIfNoEntry: false });
    if (at("index.lock") || at("locked") || !at("index")?.isFile()) return false;

    return (
      realpathSync(path) === path &&
      (await rev(lane, "--show-toplevel")) === path &&
      (await rev(lane, "HEAD")) === baseSha &&
      (await git(lane, ["symbolic-ref", "HEAD"])).toString().trim() === "refs/heads/" + branch &&
      (await rev(repo, "--path-format=absolute", "--git-common-dir")) ===
        (await rev(lane, "--path-format=absolute", "--git-common-dir"))
    );
  } catch {
    return false;
  }
}
const unsafeCleanup = "签出中断，未能安全清理工作区。请检查 ";
export const createTree = gitOperation(addTree);
async function addTree(payload: unknown, add = tryGit): Promise<ExecutorResult> {
  const lane = tree(payload);
  const { worktreePath: path, branch, baseSha } = lane;
  const repo = primary(lane);
  if (lstatSync(path, { throwIfNoEntry: false })) return { kind: "failed", error: path };
  const ref = "refs/heads/" + branch;
  if ((await git(repo, ["for-each-ref", "--format=%(refname)", ref])).toString().split("\n").includes(ref))
    return { kind: "failed", error: branch };
  const adminExisted = !!lstatSync(lane.worktreeAdminDir, { throwIfNoEntry: false });
  const added = await add(repo, ["worktree", "add", "-b", branch, path, baseSha]);
  if (added.interrupted) {
    // Only this live executor knows it started the checkout. A crash probe never deletes anything.
    try {
      if (adminExisted || lane.gitCommonDir !== join(lane.repo, ".git") || (await rev(lane, "HEAD")) !== baseSha)
        throw new Error("Identity changed");
      await git(repo, ["worktree", "remove", "--force", "--force", "--", path]);
      await git(repo, ["update-ref", "-d", ref, baseSha]);
    } catch {
      return { kind: "failed", error: unsafeCleanup + path };
    }
    return { kind: "failed", error: "签出中断，已清理未完成的工作区。" };
  }
  if (!added.ok) return { kind: "failed", error: path + " (" + branch + ")" };
  return (await probeTree(payload)) ? { kind: "completed" } : { kind: "ambiguous" };
}

export function pendingSetup(ctx: ReadContext, row: OutboxRow) {
  const t = row.subject && current(ctx, row.subject);
  const check = fenceSchema.decode(row.payload);
  return t && check.ok && matches(t.a, check.value) && t.a.state === "queued" ? t : undefined;
}
export function uncertainSetup(ctx: ReadContext, row: OutboxRow): Writes {
  const t = pendingSetup(ctx, row);
  return t ? update(t, move(t.a, "outcome_unknown", "setup_unconfirmed"), "rule:dispatch.setup") : {};
}

function startHost(t: Current): Writes {
  if (t.row.fields["treeReady"]) return {};
  const { a } = t;
  return {
    ...update(t, a, "rule:dispatch.worktree", { treeReady: true }),
    effects: [
      {
        type: "dispatch.host",
        dedupeKey: "host:" + a.attemptId,
        serialKey: "attempt:" + a.attemptId,
        subject: a.taskId,
        payload: { ...fence(a), laneId: a.laneId },
        preconditions: [
          { kind: "attempt.current", ref: a.taskId, expected: fence(a) },
          { kind: "mandate.version", ref: a.taskId, expected: t.mandate.version },
        ],
      },
    ],
  };
}

export function registerWorktree(registry: Registry, create = createTree) {
  registry.registerEffect({
    type: "dispatch.worktree",
    class: "probeable",
    deadlineMs: 120000,
    probe: {
      maxErrors: 1,
      run: async (e) => ((await probeTree(e.payload)) ? { kind: "confirmed" } : { kind: "not_confirmed" }),
    },
    onUnknown: uncertainSetup,
    onResult(ctx, row, result) {
      const t = pendingSetup(ctx, row);
      if (!t) return {};
      return result.kind === "completed"
        ? startHost(t)
        : update(t, move(t.a, "failed", "agent_start"), "rule:dispatch.worktree", {
            failure: result.kind === "failed" ? result.error : undefined,
            ...(result.kind === "failed" &&
            (result.error === alternatesWarning || result.error === unsafeCleanup + t.place.worktreePath)
              ? { lastProgress: result.error }
              : {}),
          });
    },
  });
  registry.registerExecutor("dispatch.worktree", async (e) => {
    try {
      return await create(e.payload);
    } catch (error) {
      if (gitFailure(error, "") === alternatesWarning) return { kind: "failed", error: alternatesWarning };
      throw error;
    }
  });
}

// C1 does not call onResult for probe confirmations. Subscribe before scanning so a
// crash between confirmation and continuation is indistinguishable from a live probe.
export async function followSetup(
  store: Store,
  type: string,
  prepare?: (row: OutboxRow) => Promise<(t: Current) => Writes>,
) {
  const advance = async (row: OutboxRow) => {
    if (row.type !== type || row.status !== "done" || row.phase !== "probe") return;
    const continuation = prepare ? await prepare(row) : startHost;
    const r = await store.commit(
      {
        actor: "module:dispatch",
        name: "dispatch.confirmed",
        commandId: store.ports.ids.id("cmd"),
        args: { id: row.id },
      },
      (ctx) => {
        const t = pendingSetup(ctx, row);
        return { result: {}, ...(t ? continuation(t) : {}) };
      },
    );
    if (!r.ok) throw new Error(r.error.code);
  };
  const failures: unknown[] = [];
  const close = store.subscribe(["outbox"], (e) => {
    if (e.kind === "outbox") void advance(e.outbox).catch((error: unknown) => failures.push(error));
  });
  for (const row of store.outbox.rows()) await advance(row);
  return { close, failures };
}
