import { isIdOf, isRequestKey, DECISIONS, type CommandArgs, type CommandId } from "@talktalk/protocol";

import { ITEM_KIND, readItem } from "../../../attention/records.ts";
import { appendGrant } from "../../../authz/grants/append.ts";
import { mandateOf } from "../../../authz/mandate/persist.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import { failure } from "../../../store/errors.ts";
import type { Store } from "../../../store/store.ts";
import { identity, queue } from "../decide/gate.ts";
import { answerQuestion } from "../questions/answer.ts";
import { REQUEST, currentTask } from "../requests/intake.ts";
import { mapDecision } from "./mapping.ts";
import { move } from "./move.ts";
import { screen, refuseSecret } from "./secret.ts";

export function answer(
  store: Store,
  commandId: CommandId,
  actor: string,
  args: CommandArgs<"attention.answer">,
  redactor = new Redactor(),
) {
  const blocked = screen(redactor, args.answer);
  return store.commitInternal(
    { commandId, name: "attention.answer", actor, args: blocked ? { attentionId: args.attentionId, blocked } : args },
    (ctx) => {
      if (actor !== "owner") return { reject: failure("not_permitted", "Only the owner may answer") };
      const link = ctx.record(ITEM_KIND, args.attentionId);
      const item = link && readItem(link);
      if (blocked && link && item?.state === "open") return refuseSecret(ctx, link, item);
      const stale = failure("stale_origin", "This request is no longer pending");
      if (item?.kind === "question" && item.state === "open") return answerQuestion(ctx, item, args.answer);
      if (!item || item.state !== "open" || item.kind !== "approval" || !("attemptId" in item.origin))
        return { reject: stale };
      const approval = ctx.get("approval", item.subject.id);
      if (!approval || approval.state !== "pending" || !isIdOf("approval", approval.id)) return { reject: stale };
      const o = identity(approval),
        task = currentTask(ctx, o),
        key = approval.fields["requestKey"];
      if (!isRequestKey(key)) return { reject: stale };
      const record = ctx.record(REQUEST, key);
      const timers = ctx.timer(approval.id)?.armed ? [{ op: "disarm" as const, id: approval.id }] : [];
      if (
        !task ||
        !record ||
        record.fields["state"] !== "open" ||
        record.fields["approvalId"] !== approval.id ||
        item.origin.requestKey !== key ||
        item.origin.attemptId !== o.attemptId ||
        item.origin.generation !== o.generation ||
        item.origin.taskId !== o.taskId ||
        !currentTask(ctx, identity(record))
      ) {
        return {
          reject: stale,
          record: {
            changes: [move(approval, "superseded", "code:relay.origin", task ? "cleared" : "task_ended")],
            timers,
          },
        };
      }
      if (typeof approval.fields["deadline"] === "number" && ctx.nowMs >= approval.fields["deadline"])
        return { reject: stale };
      const value = args.answer;
      const selected = "decision" in value ? value.decision : "optionId" in value ? value.optionId : undefined;
      const decision = DECISIONS.find((opt) => opt === selected);
      if (!decision || !item.options.some((opt) => opt.id === decision))
        return { reject: failure("not_permitted", "Decision is not offered") };
      const reply = mapDecision(decision, record.fields["availableDecisions"]);
      if (!reply) return { reject: failure("not_permitted", "Agent does not support this decision") };
      const mandate = mandateOf(task);
      if (!mandate) return { reject: failure("gate_refused", "No current mandate") };
      const grant =
        decision === "allow_for_task"
          ? appendGrant(ctx, {
              taskId: o.taskId,
              actor,
              expectedVersion: mandate.version,
              ref: commandId,
              approvalId: approval.id,
              grantId: ctx.newId("grant"),
              at: ctx.at,
              action: record.fields["normalized"],
              secretFound: (t) => redactor.spans(t).length > 0,
            })
          : undefined;
      if (grant && !grant.ok) return { reject: failure("not_permitted", "Grant unavailable"), record: grant.writes };

      const effect = queue(ctx, task, o, key, grant?.mandate.version ?? mandate.version, reply, "owner", approval.id);
      return {
        result: {},
        ...grant?.writes,
        changes: [
          ...(grant?.writes.changes ?? []),
          {
            ...move(approval, "sending", "owner"),
            refs: { action: approval.fields["auditAction"] ?? null, decision, requestKey: key },
            fields: { decision, decidedBy: "owner", note: "note" in value ? value.note : undefined },
          },
        ],
        records: [
          {
            op: "update",
            kind: REQUEST,
            id: key,
            expectedVersion: record.version,
            fields: { effectId: effect.id, decision: reply },
            decider: "owner",
          },
        ],
        effects: [effect],
        timers,
      };
    },
  );
}
