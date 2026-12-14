import { realpathSync } from "node:fs";

import { s, errorFrom, fields, type LaneId } from "@talktalk/protocol";

import type { LaneEndpoint } from "../lanes/endpoint/endpoint.ts";
import type { Registry } from "../store/registry.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { registerStop } from "./cancel.ts";
import { denied } from "./domain/owner-commands.ts";
import { fence } from "./domain/task-machine.ts";
import { gitOperation, primary, laneFields, type GitRoot } from "./git-identity.ts";
import { git } from "./git.ts";
import { review } from "./review-actions.ts";
import { current, update } from "./rows.ts";

export function discard(id: string): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return denied();
    const t = current(ctx, id);
    if (t?.a.state === "awaiting_review") return review(id, { type: "discard" })(ctx);
    if (!t || !["failed", "cancelled", "outcome_unknown"].includes(t.a.state))
      return { reject: errorFrom("precondition_failed", "Work still active", { details: { reason: "not_terminal" } }) };
    if (!t.row.fields["treeReady"] || t.row.fields["discarded"])
      return { reject: errorFrom("precondition_failed", "No confirmed worktree") };
    return {
      result: {},
      ...update(t, t.a, "owner", { discardRequested: true, collectEvidence: false }),
      effects: [
        {
          type: "dispatch.discard",
          subject: id,
          serialKey: "attempt:" + t.a.attemptId,
          dedupeKey: "discard:" + t.a.attemptId + ":" + t.row.version,
          payload: { ...t.place, laneId: t.a.laneId, attemptId: t.a.attemptId },
          preconditions: [{ kind: "attempt.current", ref: id, expected: fence(t.a) }],
        },
      ],
    };
  };
}
export function openLane(id: string): Handler<JsonObject> {
  return (ctx) => {
    if (ctx.command.actor !== "owner") return denied();
    const t = current(ctx, id);
    if (!t?.row.fields["treeReady"] || t.row.fields["discardRequested"])
      return { reject: errorFrom("precondition_failed", "Worktree unavailable") };
    return {
      result: {},
      effects: [
        {
          type: "dispatch.openLane",
          subject: id,
          payload: t.place.worktreePath,
          dedupeKey: "open:" + ctx.command.commandId,
          preconditions: [{ kind: "attempt.current", ref: id, expected: fence(t.a) }],
        },
      ],
    };
  };
}
const target = s.object({
  repo: fields.absPath,
  ...laneFields,
  laneId: s.id("lane"),
  attemptId: s.id("attempt"),
});
const rev = async (path: GitRoot, ...args: string[]) => (await git(path, args)).toString().trim();
const remove = gitOperation(removeTree);
async function removeTree(payload: unknown) {
  const p = target.decode(payload);
  if (!p.ok) throw new Error("Invalid target");
  const { worktreePath: path, branch } = p.value;
  const repo = primary(p.value);
  const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
  const ref = "refs/heads/" + branch;
  if (
    realpathSync(path) !== path ||
    (await rev(p.value, "rev-parse", "--show-toplevel")) !== path ||
    (await rev(p.value, "symbolic-ref", "HEAD")) !== ref ||
    (await rev(p.value, ...common)) !== (await rev(repo, ...common))
  )
    throw new Error("Worktree identity changed");
  const tip = await rev(p.value, "rev-parse", "HEAD");
  await git(repo, ["worktree", "remove", "--force", "--", path]);
  await git(repo, ["update-ref", "-d", ref, tip]);
}
type Control = {
  endpoint: Pick<LaneEndpoint, "send" | "onEvent" | "connected">;
  release: (id: LaneId) => void;
  alive: (id: LaneId) => boolean;
  terminal: readonly [string, ...string[]];
};
export function registerTermination(registry: Registry, control: Control) {
  const { endpoint } = control;
  registerStop(registry, async (lane) => {
    if (endpoint.connected(lane)) {
      const closed = Promise.withResolvers<void>();
      const off = endpoint.onEvent((e) => {
        if (e.kind === "closed" && e.laneId === lane) closed.resolve();
      });
      try {
        endpoint.send(lane, { type: "lane.closeTt" });
        if (endpoint.send(lane, { type: "lane.stop", reason: "task_ended" })) await closed.promise;
      } finally {
        off();
      }
    } else if (control.alive(lane)) throw new Error("Host disconnected");
    control.release(lane);
  });
  registry.registerEffect({
    type: "dispatch.discard",
    class: "once",
    deadlineMs: 30000,
    onResult(ctx, row, result) {
      const t = row.subject && current(ctx, row.subject),
        p = target.decode(row.payload);
      if (!t || !p.ok || p.value.attemptId !== t.a.attemptId) return {};
      return update(t, t.a, "owner", { discarded: result.kind === "completed", discardRequested: false });
    },
  });
  registry.registerExecutor("dispatch.discard", async (e) => {
    const p = target.decode(e.payload);
    if (!p.ok || control.alive(p.value.laneId)) return { kind: "failed", error: "host_active" };
    try {
      await remove(e.payload);
      return { kind: "completed" };
    } catch {
      return { kind: "failed", error: "discard_failed" };
    }
  });
  registry.registerEffect({ type: "dispatch.openLane", class: "once", deadlineMs: 30000 });
  registry.registerExecutor("dispatch.openLane", async (e) => {
    if (typeof e.payload !== "string" || realpathSync(e.payload) !== e.payload) return { kind: "failed" };
    const child = Bun.spawn([...control.terminal, e.payload], {
      cwd: e.payload,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    });
    child.unref();
    return { kind: "completed" };
  });
}
