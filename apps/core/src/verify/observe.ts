import { fields, s, prObservationKey, type TaskId, type CiState, type PrState } from "@talktalk/protocol";

import { move } from "../dispatch/domain/task-machine.ts";
import { current, decodeTask, update, type Location } from "../dispatch/rows.ts";
import { Redactor } from "../secrets/redaction.ts";
import { isRecord } from "../store/record.ts";
import type { Store } from "../store/store.ts";
import type { Handler, JsonObject } from "../store/types.ts";
import { internal } from "./lock.ts";
import type { Gh } from "./push-pr.ts";

export type Observation = { state: PrState; ci: CiState; head: string; merge: string | null; failed: string[] };
const view = s.object({
  state: s.enum(["OPEN", "CLOSED", "MERGED"] as const),
  headRefOid: fields.sha,
  mergeCommit: s.nullable(s.object({ oid: fields.sha })),
});
const prNumber = s.object({ number: s.int({ min: 1 }) });
export async function observe(gh: Gh, number: number): Promise<Observation> {
  const raw: unknown = JSON.parse(
    await gh(["pr", "view", String(number), "--json", "state,headRefOid,mergeCommit,statusCheckRollup"]),
  );
  const result = view.decode(raw);
  if (!result.ok || !isRecord(raw) || !Array.isArray(raw["statusCheckRollup"])) throw Error("Invalid pull request");
  const { headRefOid: head, state, mergeCommit } = result.value;
  const checks: unknown[] = raw["statusCheckRollup"];
  let pending = false;
  const failed: string[] = [];
  for (const check of checks) {
    if (!isRecord(check)) throw Error("Invalid check");
    const status = check["conclusion"] || check["state"];
    if (
      ["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED", "STALE"].some(
        (v) => v === status,
      )
    ) {
      const name = check["name"] ?? check["context"];
      failed.push(typeof name === "string" ? name : "CI");
    } else if (!["SUCCESS", "SKIPPED", "NEUTRAL"].some((v) => v === status)) pending = true;
  }
  return {
    state: state === "OPEN" ? "open" : state === "MERGED" ? "merged" : "closed",
    ci: failed.length ? "red" : pending ? "pending" : checks.length ? "green" : "none",
    failed,
    head,
    merge: mergeCommit?.oid ?? null,
  };
}

export function observed(
  id: TaskId,
  number: number,
  tip: string,
  fact: Observation,
  redactor = new Redactor(),
): Handler<JsonObject> {
  return (ctx) => {
    const t = current(ctx, id);
    const pr = prNumber.decode(t?.row.fields["pr"]);
    if (
      ctx.command.actor !== "module:verification" ||
      !t ||
      t.a.state !== "awaiting_merge" ||
      !pr.ok ||
      pr.value.number !== number ||
      t.row.fields["pushedSha"] !== tip
    )
      return { result: { ignored: true } };
    const key = prObservationKey(id, number, fact.state, fact.ci, fact.merge);
    if (t.row.fields["lastObservation"] === key && t.row.fields["observedHead"] === fact.head)
      return { result: { duplicate: true } };
    const patch = {
      lastObservation: key,
      observedHead: fact.head,
      pr: { number, ci: fact.ci === "none" ? "green" : fact.ci },
      mergeSha: fact.merge,
    };
    const decider = "rule:verify.observe";
    const writes =
      fact.state === "closed"
        ? update(t, move(t.a, "failed", "pr_closed"), decider, patch)
        : fact.state === "merged" && fact.merge
          ? update(t, move(t.a, "finalizing"), decider, { ...patch, cleanupReady: true })
          : update(t, { ...t.a, reason: fact.ci === "red" ? "ci_failed" : null }, decider, {
              ...patch,
              text:
                fact.ci === "red"
                  ? "检查失败，送回修复：" + redactor.text(fact.failed.join("、")).slice(0, 3500)
                  : undefined,
            });
    return {
      result: {},
      ...writes,
      audit: [
        {
          entity: "task",
          id,
          decider,
          reason: "pr.observed",
          refs: { key, number, state: fact.state, ciState: fact.ci, mergeSha: fact.merge },
        },
      ],
    };
  };
}

export function observePullRequests(
  store: Store,
  gh: (place: Location) => Gh,
  onMerged: (id: TaskId) => void,
  intervalMs = 60000,
  redactor = new Redactor(),
) {
  const active = new Map<TaskId, Promise<void>>();
  const failures: unknown[] = [];
  let stopped = false;
  async function read(id: TaskId) {
    const t = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === id));
    const pr = prNumber.decode(t?.row.fields["pr"]);
    const tip = fields.sha.decode(t?.row.fields["pushedSha"]);
    if (!t || t.a.state !== "awaiting_merge" || !pr.ok || !tip.ok) return;
    const number = pr.value.number;
    const fact = await observe(gh(t.place), number);
    const result = await store.commit(internal(store, "pr.observed"), observed(id, number, tip.value, fact, redactor));
    if (!result.ok) throw Error(result.error.code);
    if (fact.state === "merged" && fact.merge && !result.value["ignored"]) onMerged(id);
  }
  function refresh(id: TaskId) {
    const running = active.get(id);
    if (running) return running;
    const promise = read(id).finally(() => {
      active.delete(id);
    });
    active.set(id, promise);
    return promise;
  }
  function arm(): () => void {
    return store.ports.scheduler.after(intervalMs, () => {
      if (stopped) return;
      for (const row of store.snapshot(["tasks"]).rows) {
        const task = decodeTask(row);
        if (task?.a.state === "awaiting_merge")
          void refresh(task.a.taskId).catch((error: unknown) => {
            failures.push(error);
          });
      }
      cancel = arm();
    });
  }
  let cancel = arm();
  return {
    refresh,
    failures,
    stop() {
      stopped = true;
      cancel();
    },
    async idle() {
      await Promise.all(active.values());
    },
  };
}
