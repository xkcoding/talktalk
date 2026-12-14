import { fields, isIdOf, s, type EntityId } from "@talktalk/protocol";

import type { ReadContext, StateRow } from "../store/types.ts";
import { itemKey } from "./dedupe.ts";
import { createItem, type Item } from "./item.ts";

const taskOrigin = s.object({
  taskId: s.id("task"),
  attemptId: s.id("attempt"),
  generation: fields.generation,
  requestKey: s.optional(fields.requestKey),
});
const text = (row: StateRow, name: string): string => (typeof row.fields[name] === "string" ? row.fields[name] : "");
function originOf(row: StateRow): Item["origin"] {
  const parsed = taskOrigin.decode({ ...row.fields, taskId: row.entity === "task" ? row.id : row.fields["taskId"] });
  if (parsed.ok) return parsed.value;
  if (row.entity === "credential" && isIdOf("cred", row.id)) return { credentialId: row.id };
  if (row.entity === "job") return { jobId: row.id, runId: text(row, "runId") };
  return { entity: row.entity, id: row.id };
}

export function classifyItem(ctx: ReadContext, row: StateRow): { readonly item: Item; readonly fallback: boolean } {
  const subject = { entity: row.entity, id: row.id };
  const origin = originOf(row);
  const rawKind =
    row.entity === "question" || row.entity === "approval"
      ? row.entity
      : row.entity === "credential"
        ? "credential"
        : row.entity === "source"
          ? "source"
          : row.state === "awaiting_review" || (row.state === "awaiting_merge" && row.reason === "ci_failed")
            ? "review"
            : row.state === "awaiting_merge"
              ? "merge"
              : row.state === "outcome_unknown"
                ? "unknown_outcome"
                : row.state === "waiting_approval"
                  ? "approval"
                  : "blocked";
  const kind =
    (rawKind === "approval" && !("requestKey" in origin && origin.requestKey)) ||
    (rawKind === "question" && !("attemptId" in origin))
      ? "blocked"
      : rawKind;
  const fallback = kind === "blocked" && row.state !== "blocked";
  const action = s.object({ summary: s.string({ max: 4000 }) }).decode(row.fields["action"]);
  const question = fallback ? "此事项需要你处理。" : text(row, "text") || (action.ok ? action.value.summary : "");
  const context = {
    agent: text(row, "agent") || text(row, "instanceId"),
    lane: text(row, "lane") || text(row, "laneId") || text(row, "taskId") || row.id,
    changeId: text(row, "changeId"),
    text: question,
  };
  const pr = s.object({ number: s.int({ min: 1 }) }).decode(row.fields["pr"]);
  const candidate = s.object({ candidateSha: s.string({ max: 64 }) }).decode(row.fields["candidate"]);
  const discriminator =
    kind === "merge"
      ? String(pr.ok ? pr.value.number : 0)
      : kind === "review"
        ? candidate.ok
          ? candidate.value.candidateSha
          : String(row.version)
        : kind === "unknown_outcome"
          ? (row.reason ?? "unknown")
          : row.state;
  const dedupeKey = itemKey({ kind, origin, subject }, question, discriminator);
  const base = { id: ctx.newId("attention"), origin, subject, context, dedupeKey, since: ctx.at };
  const options = fields.options.decode(row.fields["options"] ?? []);
  const item =
    kind === "approval"
      ? createItem({ ...base, kind, tier: row.fields["tier"] === 1 ? 1 : row.fields["tier"] === 2 ? 2 : 3 })
      : kind === "question"
        ? createItem({ ...base, kind, choices: options.ok ? options.value : [] })
        : createItem({ ...base, kind, displayState: row.state });
  return { item: { ...item, displayState: row.state }, fallback };
}

export function sameSubject(item: Item, entity: EntityId, id: string): boolean {
  return item.subject.entity === entity && item.subject.id === id;
}
