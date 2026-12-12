import { createHash } from "node:crypto";

import { dedupeKey, normalizeQuestion } from "@talktalk/protocol";

import { Redactor } from "../secrets/redaction.ts";
import type { ReadContext, RecordOp, RecordRow, Writes } from "../store/types.ts";
import { redactItem } from "./content.ts";
import type { Item } from "./item.ts";
import { ITEM_KIND, jsonFields, readItem } from "./records.ts";

/** The normalized text's digest is computed before redaction, which must not collapse identities. */
export function itemKey(item: Pick<Item, "kind" | "origin" | "subject">, text: string, discriminator = ""): string {
  const origin = item.origin;
  if (item.kind === "question" && "attemptId" in origin)
    return dedupeKey.question(origin.attemptId, createHash("sha256").update(normalizeQuestion(text)).digest("hex"));
  if (item.kind === "approval" && "requestKey" in origin && origin.requestKey !== undefined)
    return dedupeKey.approval(origin.requestKey);
  if (item.kind === "credential" && "credentialId" in origin) return dedupeKey.credential(origin.credentialId);
  if (item.kind === "review" && "taskId" in origin) return dedupeKey.review(origin.taskId, discriminator);
  if (item.kind === "merge" && "taskId" in origin) return dedupeKey.merge(origin.taskId, Number(discriminator));
  if (item.kind === "unknown_outcome" && "taskId" in origin)
    return dedupeKey.unknown(origin.taskId, origin.generation, discriminator);
  return `${item.kind}:${item.subject.entity}:${item.subject.id}:${discriminator}`;
}

export function itemUpdate(row: RecordRow, item: Item): RecordOp {
  return {
    op: "update",
    kind: ITEM_KIND,
    id: row.id,
    expectedVersion: row.version,
    fields: jsonFields({ item }),
    decider: item.decider,
  };
}

/** Called inside the writer transaction: a concurrent loser sees the winner's committed row. */
export function raiseItem(
  ctx: ReadContext,
  proposed: Item,
  redactor = new Redactor(),
): { readonly item: Item; readonly writes: Writes } {
  const matches = ctx
    .records(ITEM_KIND)
    .map(readItem)
    .filter((item) => item.dedupeKey === proposed.dedupeKey);
  const open = matches.find((item) => item.state === "open");
  if (open?.kind === "approval" && open.subject.entity === "task" && proposed.subject.entity === "approval") {
    const record = ctx.record(ITEM_KIND, open.id);
    if (!record) throw new Error("missing shared approval item");
    const item = { ...redactItem(proposed, redactor), id: open.id, since: open.since };
    return { item, writes: { records: [itemUpdate(record, item)] } };
  }
  if (open !== undefined)
    return { item: open, writes: { audit: [{ entity: ITEM_KIND, id: open.id, decider: "rule:attention.dedupe" }] } };
  // ULIDs preserve creation order even when the wall clock is equal; since changes on resolution.
  const previous = matches.toSorted((a, b) => a.id.localeCompare(b.id)).at(-1);
  const item = {
    ...redactItem(proposed, redactor),
    ...(previous === undefined ? {} : { previousItemId: previous.id }),
  };
  return {
    item,
    writes: {
      records: [{ op: "insert", kind: ITEM_KIND, id: item.id, fields: jsonFields({ item }), decider: item.decider }],
    },
  };
}
