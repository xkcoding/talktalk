import type { CommandArgs } from "@talktalk/protocol";

import { itemUpdate } from "../../../attention/dedupe.ts";
import type { Item } from "../../../attention/item.ts";
import { REDACTED, type Redactor } from "../../../secrets/redaction.ts";
import { failure } from "../../../store/errors.ts";
import type { ReadContext, RecordRow } from "../../../store/types.ts";

const message = "回答包含敏感信息。请在任务授权中添加凭证引用（credential ref），再重新派发任务。";
export function screen(redactor: Redactor, answer: CommandArgs<"attention.answer">["answer"]) {
  const value = "decision" in answer ? answer.note : "text" in answer ? answer.text : answer.optionId;
  if (value === undefined) return undefined;
  try {
    const safe = redactor.text(value);
    if (safe === value && redactor.spans(value).length === 0) return undefined;
  } catch {
    // Redaction limit: treat the entire answer as sensitive.
  }
  return "decision" in answer ? { decision: answer.decision, note: REDACTED } : { text: REDACTED };
}
export function refuseSecret(ctx: ReadContext, link: RecordRow, item: Item) {
  const row = ctx.get(item.subject.entity, item.subject.id);
  const reject = failure("not_permitted", message);
  if (!row || row.state !== "pending") return { reject };
  return {
    reject,
    record: {
      changes: [
        {
          op: "update" as const,
          entity: row.entity,
          id: row.id,
          expectedVersion: row.version,
          fields: { blockedAnswer: REDACTED },
          decider: "code:relay.secret",
        },
      ],
      records: [
        itemUpdate(link, {
          ...item,
          context: {
            ...item.context,
            text: item.context.text.replace("\n" + message, "").slice(0, 3999 - message.length) + "\n" + message,
          },
          decider: "code:relay.secret",
        }),
      ],
    },
  };
}
