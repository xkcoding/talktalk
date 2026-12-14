import { fields, isRequestKey, s, type Infer } from "@talktalk/protocol";

import { jsonFields } from "../../../attention/records.ts";
import { mandateOf } from "../../../authz/mandate/persist.ts";
import { MANDATE_VERSION_PRECONDITION } from "../../../authz/register.ts";
import type { ReadContext, RecordRow, StateRow, EffectSpec, Change } from "../../../store/types.ts";
import { move } from "../answer/move.ts";
import { identity, ANSWER } from "../decide/gate.ts";
import { REQUEST, currentTask } from "../requests/intake.ts";
export const WAIT = "relay.waiter",
  TT = "relay.tt";
const parts = s.array(s.object({ id: s.string({ max: 512 }), questionId: s.id("question") }), { max: 256 });
type Route = Pick<RecordRow, "id" | "fields">;
export function routeParts(row: Route) {
  const result = parts.decode(row.fields["parts"]);
  return result.ok ? result.value : [];
}
export const routes = (ctx: ReadContext) =>
  [...ctx.records(WAIT), ...ctx.records(REQUEST)].filter((r) => r.fields["parts"] && r.fields["state"] !== "resolved");
export type Value = Infer<typeof fields.answerValue>;
export function prepare(
  ctx: ReadContext,
  r: Route,
  task: StateRow,
  answer?: { id: string; value: Value },
): (EffectSpec & { id: ReturnType<typeof effectId> }) | undefined {
  const origin = identity(r),
    mandate = mandateOf(task);
  if (!mandate || !currentTask(ctx, origin)) return undefined;
  const entries: [string, string[]][] = [];
  let value: Value | undefined;
  for (const part of routeParts(r)) {
    const q = ctx.get("question", part.questionId);
    if (!q) return undefined;
    const result = fields.answerValue.decode(answer?.id === q.id ? answer.value : q.fields["answer"]);
    if (!result.ok) return undefined;
    const v = result.value,
      options = fields.options.decode(q.fields["options"]);
    const text =
      "text" in v ? v.text : options.ok ? options.value.find((opt) => opt.id === v.optionId)?.label : undefined;
    if (!text) return undefined;
    entries.push([part.id, [text]]);
    value = v;
  }
  if (!value) return undefined;
  const id = effectId(ctx),
    key = isRequestKey(r.id) ? r.id : undefined;
  const conditions = jsonFields({
    attemptGeneration: origin.generation,
    controlVersion: task.fields["controlVersion"],
    mandateVersion: mandate.version,
    questionState: "sending",
    requestKey: key,
  });
  return {
    id,
    type: key ? ANSWER : TT,
    subject: r.id,
    serialKey: "attempt:" + origin.attemptId,
    dedupeKey: "question:" + id,
    payload: jsonFields({
      origin,
      conditions,
      decider: "owner",
      ...(key
        ? { answer: { kind: "answers", requestKey: key, answers: Object.fromEntries(entries) } }
        : { callId: r.id, value }),
    }),
    preconditions: [
      { kind: "relay.question", ref: r.id, expected: { id, conditions } },
      { kind: MANDATE_VERSION_PRECONDITION, ref: task.id, expected: mandate.version },
    ],
  };
}
function effectId(ctx: ReadContext) {
  return ctx.newId("effect");
}

export function settle(ctx: ReadContext, r: RecordRow, cleared: boolean, changes: Change[], decider = "agent") {
  for (const part of routeParts(r)) {
    const q = ctx.get("question", part.questionId);
    if (!q || !["pending", "sending", "delivery_failed"].includes(q.state) || changes.some((c) => c.id === q.id))
      continue;
    if (routes(ctx).some((other) => other.id !== r.id && routeParts(other).some((p) => p.questionId === q.id)))
      continue;
    changes.push(cleared ? move(q, "superseded", decider, "cleared") : move(q, "answered", decider));
  }
}
export function resumeQuestions(ctx: ReadContext, o: ReturnType<typeof identity>, changes: Change[]) {
  const task = currentTask(ctx, o);
  if (
    task?.state === "blocked" &&
    task.reason === "owner_input" &&
    !ctx
      .list("question")
      .some(
        (q) =>
          q.fields["attemptId"] === o.attemptId &&
          ["pending", "sending", "delivery_failed"].includes(q.state) &&
          !changes.some((c) => c.id === q.id),
      )
  )
    changes.push(move(task, "running", "code:relay.questions_done"));
}
