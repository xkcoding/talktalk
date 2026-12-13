import { createHash } from "node:crypto";

import { TT_OPS, normalizeQuestion, dedupeKey, type RequestKey, type Infer, type QuestionId } from "@talktalk/protocol";

import type { SessionIdentity, EventOf } from "../../../adapters/contract.ts";
import { raiseItem } from "../../../attention/dedupe.ts";
import { createItem } from "../../../attention/item.ts";
import { jsonFields } from "../../../attention/records.ts";
import type { TtFrame } from "../../../lanes/endpoint/endpoint.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import type { ReadContext, Change, RecordOp, Writes } from "../../../store/types.ts";
import { currentTask, validOrigin, REQUEST } from "../requests/intake.ts";
import { WAIT, prepare } from "./routes.ts";

type Ask = Infer<typeof TT_OPS.ask.args>;
type Input = { id: string; question: string; options: NonNullable<Ask["options"]> };
function digest(o: SessionIdentity, input: Input) {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        normalizeQuestion(input.question),
        input.options.map((opt) => [opt.id, normalizeQuestion(opt.label)]),
      ]),
    )
    .digest("hex");
  return dedupeKey.question(o.attemptId, hash);
}
function rejected(o: SessionIdentity): Writes {
  return {
    audit: [{ entity: "relay", id: o.taskId, to: "rejected", reason: "stale_origin", decider: "code:relay.question" }],
  };
}

function open(
  ctx: ReadContext,
  o: SessionIdentity,
  inputs: Input[],
  route: string,
  key: RequestKey | undefined,
  meta: object,
  redactor: Redactor,
): Writes {
  const task = currentTask(ctx, o);
  if (!task || !inputs.length) return rejected(o);
  const kind = key ? REQUEST : WAIT;
  if (ctx.record(kind, route)) return {};
  const changes: Change[] = [],
    records: RecordOp[] = [];
  const ids = new Map<string, string>();
  const parts = inputs.map((input) => {
    const hash = digest(o, input);
    const existing = ctx
      .list("question")
      .find((q) => q.fields["hash"] === hash && q.fields["generation"] === o.generation);
    let questionId = existing?.id ?? ids.get(hash);
    if (!questionId) {
      const id: QuestionId = ctx.newId("question");
      questionId = id;
      ids.set(hash, id);
      const text = redactor.text(input.question);
      const options = input.options.map((opt) => ({ id: opt.id, label: redactor.text(opt.label) }));
      const agent = task.fields["agent"],
        change = task.fields["changeId"];
      const context = {
        agent: typeof agent === "string" ? agent : o.instanceId,
        lane: o.laneId,
        changeId: typeof change === "string" ? change : o.taskId,
        text,
      };
      const { item, writes } = raiseItem(
        ctx,
        createItem({
          kind: "question",
          id: ctx.newId("attention"),
          dedupeKey: hash,
          subject: { entity: "question", id },
          origin: { ...o, ...(key ? { requestKey: key } : {}) },
          choices: options,
          context,
          since: ctx.at,
        }),
        redactor,
      );
      records.push(...(writes.records ?? []));
      changes.push({
        op: "insert",
        entity: "question",
        id,
        state: "pending",
        decider: "rule:relay.owner_input",
        fields: jsonFields({
          ...o,
          ...context,
          source: key ? "agent_request" : "tt_ask",
          requestKey: key,
          hash,
          options,
          attentionId: item.id,
          action: { text, options },
        }),
        refs: jsonFields({ action: { text, options } }),
      });
    }
    return { id: input.id, questionId };
  });
  if (changes.length && task.state === "running")
    changes.push({
      op: "update",
      entity: "task",
      id: task.id,
      expectedVersion: task.version,
      state: "blocked",
      reason: "owner_input",
      decider: "rule:relay.owner_input",
    });
  const fields = jsonFields({ ...o, ...meta, parts, state: "open", requestKey: key });
  const effect = prepare(ctx, { id: route, fields }, task);
  records.push({
    op: "insert",
    kind,
    id: route,
    fields: { ...fields, ...(effect ? { effectId: effect.id } : {}) },
    decider: "agent",
  });
  return { records, changes, effects: effect ? [effect] : [] };
}

export function ttAsk(ctx: ReadContext, o: SessionIdentity, call: TtFrame, redactor = new Redactor()): Writes {
  const args = TT_OPS.ask.args.decode(call.args);
  if (
    call.op !== "ask" ||
    call.taskId !== o.taskId ||
    call.attemptId !== o.attemptId ||
    call.generation !== o.generation ||
    !args.ok
  )
    return rejected(o);
  return open(
    ctx,
    o,
    [{ id: call.callId, question: args.value.question, options: args.value.options ?? [] }],
    call.callId,
    undefined,
    { callId: call.callId },
    redactor,
  );
}

export function questionAsked(ctx: ReadContext, event: EventOf<"question.asked">, redactor = new Redactor()): Writes {
  if (event.historical) return {};
  if (!validOrigin(ctx, event) || event.source.kind !== "journal") return rejected(event.origin);
  const inputs = event.questions.map((q) => ({
    id: q.id,
    question: q.text,
    options: q.options.map((label, i) => ({ id: "option" + i, label })),
  }));
  return open(
    ctx,
    event.origin,
    inputs,
    event.requestKey,
    event.requestKey,
    {
      requestId: event.request.rpcId,
      itemId: event.itemId,
      turnId: event.turnId,
      offset: event.source.journalOffset,
      method: "item/tool/requestUserInput",
    },
    redactor,
  );
}
