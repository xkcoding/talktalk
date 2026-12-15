import { fields, isRequestKey, type QuestionId, type CommandArgs, type CommandId } from "@talktalk/protocol";

import { sameSession } from "../../../adapters/codex/request-state.ts";
import type { Item } from "../../../attention/item.ts";
import type { InternalDecision } from "../../../store/commit.ts";
import { failure } from "../../../store/errors.ts";
import type { Store } from "../../../store/store.ts";
import type { ReadContext, EffectSpec, RecordOp, StateRow } from "../../../store/types.ts";
import { move } from "../answer/move.ts";
import { hasUnknownAnswer, identity } from "../decide/gate.ts";
import type { Connection } from "../delivery/failure.ts";
import { currentTask } from "../requests/intake.ts";
import { prepare, routeParts, routes, type Value } from "./routes.ts";
const stale = failure("stale_origin", "问题已失效，请打开工作区或重新派发任务。");
function send(ctx: ReadContext, q: StateRow, value: Value, connection?: Connection): InternalDecision<null> {
  const o = identity(q),
    task = currentTask(ctx, o);
  if (!task)
    return {
      reject: stale,
      ...(q.state === "pending"
        ? { record: { changes: [move(q, "superseded", "code:relay.origin", "task_ended")] } }
        : {}),
    };
  const effects: EffectSpec[] = [],
    records: RecordOp[] = [];
  const links = routes(ctx).filter((r) => routeParts(r).some((part) => part.questionId === q.id));
  if (!links.length) return { reject: stale };
  for (const r of links) {
    if (r.fields["state"] !== "open") continue;
    if (connection && isRequestKey(r.id)) {
      if (hasUnknownAnswer(ctx, r)) return { reject: stale };
      const session = connection(o);
      if (!session || !sameSession(o, session.identity) || !session.snapshot().openRequests.includes(r.id))
        return { reject: stale };
    }
    const effect = prepare(ctx, r, task, { id: q.id, value });
    if (!effect) continue;
    effects.push(effect);
    records.push({
      op: "update",
      kind: r.kind,
      id: r.id,
      expectedVersion: r.version,
      fields: { effectId: effect.id },
      decider: "owner",
    });
  }
  if (connection && !effects.length) return { reject: stale };
  return {
    result: null,
    changes: [{ ...move(q, "sending", "owner"), fields: { answer: value, answeredBy: "owner" } }],
    effects,
    records,
  };
}
export function answerQuestion(ctx: ReadContext, item: Item, answer: CommandArgs<"attention.answer">["answer"]) {
  const q = ctx.get("question", item.subject.id);
  if (!q || q.state !== "pending" || q.fields["attentionId"] !== item.id) return { reject: stale };
  const decoded = fields.answerValue.decode(answer);
  if (
    !decoded.ok ||
    ("optionId" in answer && !item.options.some((opt) => opt.id === answer.optionId)) ||
    ("text" in answer && !answer.text.trim())
  )
    return { reject: failure("invalid_args", "Invalid question answer") };
  return send(ctx, q, decoded.value);
}
export function resendQuestion(
  store: Store,
  commandId: CommandId,
  actor: string,
  questionId: QuestionId,
  connection: Connection,
) {
  return store.commitInternal({ commandId, name: "question.resend", actor, args: { questionId } }, (ctx) => {
    if (actor !== "owner") return { reject: failure("not_permitted", "Only the owner may resend") };
    const q = ctx.get("question", questionId),
      value = fields.answerValue.decode(q?.fields["answer"]);
    if (!q || !value.ok || q.state !== "delivery_failed") return { reject: stale };
    return send(ctx, q, value.value, connection);
  });
}
