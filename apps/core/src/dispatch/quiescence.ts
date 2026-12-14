import { s, fields } from "@talktalk/protocol";

import type { Registry } from "../store/registry.ts";
import type { Writes, ReadContext } from "../store/types.ts";
import { digest } from "./digest.ts";
import { fence, matches } from "./domain/task-machine.ts";
import { laneIdentity, alternatesWarning, gitFailure } from "./git-identity.ts";
import { current, update, type Current } from "./rows.ts";
import { fenceSchema } from "./worktree.ts";

const kind = "dispatch.sample";
const decider = "rule:dispatch.quiescence";
export function trigger(t: Current, turn: string, dueAt = 0): Writes {
  // A stable verifying sample can repeat without changing the task version.
  const id = [kind, t.a.attemptId, t.row.version, dueAt].join(":");
  if (
    turn &&
    (t.row.fields["ready"] || t.row.fields["turnComplete"]) &&
    t.row.fields["turnId"] === turn &&
    t.a.state !== "outcome_unknown"
  )
    return {};
  return { timers: [{ op: "arm", id, kind, subject: t.a.taskId, dueAt }] };
}
export function available(t: Current) {
  const f = t.row.fields;
  return t.a.state === "outcome_unknown"
    ? !!f["collectEvidence"]
    : ["running", "verifying"].includes(t.a.state) &&
        f["turnComplete"] === true &&
        !f["turnPending"] &&
        ["requests", "openItems"].every((key) => {
          const list = f[key];
          return !list || (Array.isArray(list) && !list.length);
        });
}
export type Stable = (ctx: ReadContext, t: Current, sample: Awaited<ReturnType<typeof digest>>) => Writes;
export function registerSampling(registry: Registry, stable: Stable, interval = 1000) {
  let boot = "initial";
  registry.registerRecoveryHook("dispatch.samples", 21, async (ctx) => {
    boot = ctx.bootId;
  });
  const repeat = (ctx: ReadContext, t: Current): Writes => trigger(t, "", ctx.nowMs + interval);
  registry.registerTimerHandler(kind, (ctx, timer) => {
    const t = current(ctx, timer.subject);
    if (!t || !timer.id.startsWith(kind + ":" + t.a.attemptId + ":")) return {};
    if (!available(t))
      return ["running", "blocked", "waiting_approval"].includes(t.a.state) &&
        (t.row.fields["turnComplete"] || t.row.fields["ready"])
        ? { ...repeat(ctx, t), ...update(t, t.a, decider, { sample: undefined }) }
        : {};
    return {
      effects: [
        {
          type: kind,
          subject: t.a.taskId,
          dedupeKey: timer.id + ":" + timer.generation,
          payload: { ...fence(t.a), lane: t.place, turn: t.row.fields["turnId"] ?? null },
          preconditions: [{ kind: "attempt.current", ref: t.a.taskId, expected: fence(t.a) }],
        },
      ],
    };
  });
  registry.registerEffect({
    type: kind,
    class: "idempotent",
    deadlineMs: 30000,
    onResult(ctx, row, result) {
      const t = row.subject && current(ctx, row.subject),
        f = fenceSchema.decode(row.payload);
      const input = s.object({ turn: s.nullable(s.string({ min: 1, max: 4096 })) }).decode(row.payload);
      if (!t || !f.ok || !matches(t.a, f.value) || !input.ok || input.value.turn !== (t.row.fields["turnId"] ?? null))
        return {};
      const sample = s
        .object({ headSha: fields.sha, dirtyDigest: s.string({ min: 71, max: 71 }) })
        .decode(result.kind === "completed" ? result.value : null);
      const previous = t.row.fields;
      if (
        available(t) &&
        sample.ok &&
        previous["sample"] === sample.value.dirtyDigest &&
        previous["sampleTurn"] === input.value.turn &&
        previous["sampleBoot"] === boot
      )
        return stable(ctx, t, sample.value);
      return {
        ...repeat(ctx, t),
        ...update(t, t.a, decider, {
          ...(result.kind === "failed" && result.error === alternatesWarning
            ? { lastProgress: alternatesWarning }
            : sample.ok && previous["lastProgress"] === alternatesWarning
              ? { lastProgress: undefined }
              : {}),
          sample: available(t) && sample.ok ? sample.value.dirtyDigest : undefined,
          sampleTurn: input.value.turn,
          sampleBoot: boot,
          ...(previous["sample"] ? { trace: "agent still writing" } : {}),
        }),
      };
    },
  });
  registry.registerExecutor(kind, async (e) => {
    const input = s.object({ lane: laneIdentity }).decode(e.payload);
    if (!input.ok) throw new Error("Bad sample path");
    try {
      return { kind: "completed", value: await digest(input.value.lane) };
    } catch (error) {
      return { kind: "failed", error: gitFailure(error, "unstable") };
    }
  });
}
