import type { LaneId } from "@talktalk/protocol";

import type { LaneEndpoint, LaneStatusFrame } from "../lanes/endpoint/endpoint.ts";
import type { Liveness } from "../lanes/endpoint/liveness.ts";
import { StoreError, type Failure } from "../store/errors.ts";
import type { Store } from "../store/store.ts";
import type { Writes, ReadContext } from "../store/types.ts";
import { mergeWrites } from "../store/writes.ts";
import { ended, move } from "./domain/task-machine.ts";
import { resumeReconnect, reconnectMessage, current, decodeTask, update, type Current } from "./rows.ts";
import { sessionReady } from "./session-start.ts";
import { lostContact, resolveSends } from "./unknown.ts";
import { followSetup } from "./worktree.ts";

type Task = NonNullable<ReturnType<typeof decodeTask>>;
type Relay = (t: Current) => Writes;
const rule = "rule:dispatch.recovery";
function classify(t: Current, hostLost: boolean, uncertain: boolean, clear?: Relay): Writes {
  const { a, row } = t;
  if (ended(a.state)) return {};
  if (a.state === "queued")
    return row.fields["connEpoch"] ? update(t, move(a, "outcome_unknown", "setup_unconfirmed"), rule) : {};
  if (
    ["verifying", "awaiting_review", "finalizing", "awaiting_merge"].includes(a.state) ||
    a.reason === "merge_conflict" ||
    a.reason === "remote_diverged"
  )
    return update(t, a, rule, { sessionEnded: true, reconnectPending: undefined });
  const items = row.fields["openItems"];
  const incomplete =
    !row.fields["turnComplete"] || row.fields["turnPending"] || (Array.isArray(items) && items.length > 0);
  if (!uncertain && !incomplete) {
    const resumed = resumeReconnect(t);
    if (resumed.state === "running")
      return update(t, resumed, rule, { sessionEnded: true, reconnectPending: undefined });
  }
  const writes =
    incomplete || uncertain
      ? lostContact(t, hostLost)
      : update(t, move(a, "failed", "agent_exit"), rule, { sessionEnded: true, requests: [], reviewItemsOpen: 0 });
  return mergeWrites(writes, clear?.(t) ?? {});
}

export function lossHandler(store: Store, clear?: Relay) {
  return (ctx: ReadContext, lane: LaneId, hostLost = true): Writes => {
    const id = ctx.record("dispatch.binding", lane)?.fields["taskId"];
    const t = typeof id === "string" && current(ctx, id);
    if (!t || t.a.laneId !== lane) return {};
    const uncertain = store.outbox
      .rows()
      .some(
        (r) =>
          r.serialKey === "attempt:" + t.a.attemptId &&
          r.type.startsWith("agent.") &&
          ["in_flight", "unknown"].includes(r.status),
      );
    return classify(t, hostLost, uncertain, clear);
  };
}
type Deadline = "replay_timeout" | "attach_timeout" | "resolve_timeout";
class RecoveryTimeout extends Error {
  readonly code: Deadline;
  readonly laneId: LaneId;
  readonly head: number;
  constructor(laneId: LaneId, head: number, code: Deadline) {
    super(code);
    this.code = code;
    this.laneId = laneId;
    this.head = head;
  }
}

function bounded(store: Store, lane: LaneId, code: Deadline, work: Promise<void>, head = 0, cleanup?: () => void) {
  const timeout = Promise.withResolvers<void>();
  const cancel = store.ports.scheduler.after(30000, () => {
    cleanup?.();
    timeout.reject(new RecoveryTimeout(lane, head, code));
  });
  return Promise.race([work, timeout.promise]).finally(cancel);
}

export function waitForReplay(
  store: Store,
  endpoint: Pick<LaneEndpoint, "acked" | "onEvent">,
  lane: LaneId,
  head: number,
) {
  const applied = store.snapshot(["dispatch"]).records.find((r) => r.kind === "dispatch.offset" && r.id === lane)
    ?.fields["offset"];
  if (typeof applied === "number" && applied >= head) return Promise.resolve();
  if (endpoint.acked(lane) >= head) return Promise.resolve();
  const pending = Promise.withResolvers<void>();
  const off = endpoint.onEvent((e) => {
    if (e.laneId !== lane) return;
    if (e.kind === "closed") {
      off();
      pending.reject(new Error("Lane disconnected during catch-up"));
    } else if (e.kind === "applied" && e.record.offset >= head) {
      off();
      pending.resolve();
    }
  });
  return bounded(store, lane, "replay_timeout", pending.promise, head, off);
}

type Ports = {
  probe: Pick<Liveness, "probe">["probe"];
  replay: (lane: LaneId, head: number) => Promise<void>;
  restore: (task: Task) => boolean;
  attach: (task: Task) => Promise<void>;
  clear?: Relay;
};
// C7 distinguishes a slow, still-live process from a confirmed host loss.
// Exhausting the boot budget leaves the persisted lane intact for retry.
async function reconnect(ports: Ports, lane: LaneId) {
  try {
    for (let i = 0; i < 5; i++) {
      const result = await ports.probe(lane, 3000);
      if (result.state === "lost" || (result.state === "live" && result.status.laneId === lane)) return result;
    }
  } catch (error) {
    if (error instanceof StoreError) throw error;
    // A failed transport cannot establish host loss.
    return undefined;
  }
  return undefined;
}
function checkStore(error: Failure) {
  if (error.code === "store_unavailable" || error.code === "store_busy")
    throw new StoreError(error.code, error.message);
}
function pendingReconnect(t: Current, reason = "reconnect_pending"): Writes {
  if (t.row.fields["reconnectPending"]) {
    // Never downgrade an incomplete attachment to a probe-only warning.
    if (reason === "probe_pending" || t.row.fields["reconnectReason"] === reason) return {};
    return update(t, t.a, "rule:dispatch.reconnect_pending", { reconnectReason: reason });
  }
  // C10 observes a blocked transition. Do not replace a pending approval or review.
  const pause = t.a.state === "running";
  return update(t, pause ? move(t.a, "blocked", "owner_input") : t.a, "rule:dispatch.reconnect_pending", {
    reconnectPending: true,
    reconnectReason: reason,
    ...(pause ? { reconnectBlocked: true, text: reconnectMessage } : {}),
  });
}

export function registerRecovery(store: Store, ports: Ports) {
  const loss = lossHandler(store, ports.clear);
  const failures: unknown[] = [];
  const command = (laneId: LaneId) => ({
    name: "dispatch.recover",
    commandId: store.ports.ids.id("cmd"),
    actor: "module:dispatch",
    args: { laneId },
  });
  store.registry.registerRecoveryHook("dispatch", 20, async () => {
    for (const row of store.snapshot(["tasks"]).rows) {
      const task = decodeTask(row);
      if (!task) continue;
      const { a } = task,
        lane = a.laneId;
      const pending = store.outbox.rows().filter((r) => r.serialKey === "attempt:" + a.attemptId);
      if (ended(a.state) && !pending.some((r) => r.type === "agent.interrupt" && r.status === "pending")) continue;
      if (
        a.state === "queued" &&
        !pending.some((r) => r.type === "dispatch.host" && ["in_flight", "done"].includes(r.status))
      )
        continue;
      let protectedValues = false;
      let status: LaneStatusFrame | undefined;
      let deferred: string | undefined;
      try {
        protectedValues = ports.restore(task);
        const probe = await reconnect(ports, lane);
        if (!probe) deferred = "probe_pending";
        status = probe?.state === "live" ? probe.status : undefined;
        if (status) {
          await bounded(store, lane, "replay_timeout", ports.replay(lane, status.journalHead), status.journalHead);
          if (status.agentRunning && a.state !== "queued")
            await bounded(store, lane, "attach_timeout", ports.attach(task));
        }
      } catch (error) {
        if (error instanceof StoreError) throw error;
        deferred = error instanceof RecoveryTimeout ? error.code : "reconnect_pending";
      }
      if (!deferred) {
        try {
          await bounded(store, lane, "resolve_timeout", resolveSends(store, a.attemptId));
        } catch (error) {
          if (error instanceof RecoveryTimeout) deferred = error.code;
          else if (error instanceof StoreError) {
            checkStore(error.toFailure());
            deferred = "resolve_" + error.code;
          } else throw error;
        }
      }
      const result = await store.commit(command(lane), (ctx) => {
        const t = current(ctx, a.taskId);
        if (!t || t.a.attemptId !== a.attemptId || ended(t.a.state)) return { result: {} };
        if (deferred) return { result: {}, ...pendingReconnect(t, deferred) };
        let writes: Writes = {};
        if (!status?.agentRunning || (row.fields["connEpoch"] && status.connEpoch !== row.fields["connEpoch"]))
          writes = loss(ctx, lane, !status);
        else if (!protectedValues || t.row.fields["reconnectPending"])
          writes = update(t, resumeReconnect(t), rule, {
            reconnectPending: undefined,
            ...(!protectedValues ? { redactionWarning: "exact-value redaction unavailable" } : {}),
          });
        return { result: {}, ...writes };
      });
      if (!result.ok) {
        // Use a fresh receipt and re-read the attempt. Never persist the refused payload.
        checkStore(result.error);
        const refused = result.error.code;
        const fallback = await store.commit({ ...command(lane), name: "dispatch.defer" }, (ctx) => {
          const t = current(ctx, a.taskId);
          if (!t || t.a.attemptId !== a.attemptId || ended(t.a.state)) return { result: {} };
          return {
            result: {},
            ...pendingReconnect(t, "recovery_commit_refused"),
            audit: [
              {
                entity: "task",
                id: a.taskId,
                decider: rule,
                reason: "recovery_commit_refused",
                refs: { attemptId: a.attemptId, refused },
              },
            ],
          };
        });
        if (!fallback.ok) {
          checkStore(fallback.error);
          failures.push({ lane, refused, code: fallback.error.code });
        }
      }
    }
  });
  // C1 confirms probeable effects without re-running their result hooks.
  return async () => {
    const trees = await followSetup(store, "dispatch.worktree");
    const hosts = await followSetup(store, "dispatch.host", async (row) => {
      const task = decodeTask(store.snapshot(["tasks"]).rows.find((r) => r.id === row.subject));
      if (
        !task ||
        task.a.state !== "queued" ||
        task.row.fields["connEpoch"] ||
        task.row.fields["reconnectPending"] ||
        row.serialKey !== "attempt:" + task.a.attemptId
      )
        return () => ({});
      const lane = task.a.laneId;
      const probe = await reconnect(ports, lane);
      if (!probe) return pendingReconnect;
      const status =
        probe.state === "live" && probe.status.laneId === lane && probe.status.agentRunning ? probe.status : undefined;
      // Recheck the attempt fence inside followSetup after the asynchronous probe.
      return (t) =>
        status ? sessionReady(t, status.connEpoch) : update(t, move(t.a, "outcome_unknown", "setup_unconfirmed"), rule);
    });
    const close = store.subscribe(["dispatch", "outbox"], (event) => {
      if (
        (event.kind === "record" && event.record.kind === "dispatch.offset") ||
        (event.kind === "outbox" && event.outbox.status === "unknown")
      )
        void resolveSends(store).catch((error: unknown) => failures.push(error));
    });
    return {
      close() {
        close();
        trees.close();
        hosts.close();
      },
      errors: () => [...trees.failures, ...hosts.failures, ...failures],
    };
  };
}

export function observeExits(store: Store, endpoint: LaneEndpoint, clear?: Relay, liveness?: Pick<Liveness, "probe">) {
  const loss = lossHandler(store, clear);
  const failures: unknown[] = [];
  const close = endpoint.onEvent((e) => {
    if (e.kind === "closed" && liveness) {
      // A closing socket can precede process reaping. C7 waits for a reconnect,
      // checks process identity again, then records a lost host exactly once.
      void liveness.probe(e.laneId, 3000).catch((error: unknown) => failures.push(error));
    }
    if (e.kind !== "applied" || e.record.dir !== "meta" || e.record.event !== "process.exited") return;
    const { laneId } = e;
    void store
      .commit(
        { commandId: store.ports.ids.id("cmd"), actor: "module:dispatch", name: "dispatch.exit", args: { laneId } },
        (ctx) => ({ result: {}, ...loss(ctx, laneId, false) }),
      )
      .then((r) => {
        if (!r.ok) failures.push(r.error);
        return r;
      })
      .catch((error: unknown) => failures.push(error));
  });
  return { close, failures };
}
