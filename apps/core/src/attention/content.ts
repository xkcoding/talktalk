import { Redactor } from "../secrets/redaction.ts";
import { attentionStates, reasonLabel } from "./catalogue.ts";
import type { Item } from "./item.ts";

/** Identity keys are not rewritten. Only display text passes through the credential filter. */
export function redactItem(item: Item, redactor: Redactor): Item {
  return {
    ...item,
    context: {
      agent: redactor.text(item.context.agent),
      lane: redactor.text(item.context.lane),
      changeId: redactor.text(item.context.changeId),
      text: redactor.text(item.context.text),
    },
    options: item.options.map((option) => ({ id: option.id, label: redactor.text(option.label) })),
  };
}

/** This port accepts only routing identity and owner-owned display name, never an agent message. */
export function notificationContent(
  subject: {
    readonly entity: string;
    readonly id: string;
    readonly state: string;
    readonly reason?: string;
    readonly displayName: string;
  },
  redactor: Redactor,
): { readonly title: string; readonly body: string } {
  const spec = attentionStates.find((entry) => entry.entity === subject.entity && entry.state === subject.state);
  const label = spec?.label ?? "等你处理";
  const reason = reasonLabel(subject.entity, subject.state, subject.reason);
  const action = spec?.kind === "success" ? "打开躬行查看结果。" : "打开躬行查看详情。";
  // The boundary accepts a change identifier, never a free-form display title or agent excerpt.
  const name =
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(subject.displayName) && subject.displayName.length <= 80
      ? subject.displayName
      : "躬行";
  return {
    title: redactor.text(`${spec?.entityLabel ?? "事项"} · ${name}`),
    body: redactor.text(`${label}${reason === undefined ? "" : `：${reason}`}。${action}`),
  };
}
