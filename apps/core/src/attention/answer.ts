import type { CommandArgs, CommandId } from "@talktalk/protocol";

import { failure } from "../store/errors.ts";
import type { Store } from "../store/store.ts";
import type { Change, EffectSpec, ReadContext } from "../store/types.ts";
import { itemUpdate } from "./dedupe.ts";
import { reduceItem, type Item } from "./item.ts";
import { ITEM_KIND, readItem } from "./records.ts";

type Answer = CommandArgs<"attention.answer">["answer"];
export interface OriginResolver {
  /** The owning module checks attempt, generation, request id and connection epoch together. */
  isCurrent(
    item: Item,
    ctx: ReadContext,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: "cleared" | "task_ended" };
  delivery(
    item: Item,
    answer: Answer,
    ctx: ReadContext,
  ): { readonly changes: readonly Change[]; readonly effect: EffectSpec };
}
export type OriginResolvers = Readonly<Partial<Record<"approval" | "question", OriginResolver>>>;

function validAnswer(item: Item, answer: Answer): boolean {
  if ("text" in answer) return item.freeText && answer.text.length > 0 && answer.text.length <= 4000;
  if ("decision" in answer && item.kind !== "approval") return false;
  const optionId = "decision" in answer ? answer.decision : answer.optionId;
  return item.options.some((option) => option.id === optionId);
}

/** C1's receipted rejection-with-writes path keeps stale supersession and the error atomic. */
export function answerAttention(
  store: Store,
  commandId: CommandId,
  actor: string,
  args: CommandArgs<"attention.answer">,
  resolvers: OriginResolvers,
) {
  return store.commitInternal({ commandId, name: "attention.answer", actor, args }, (ctx) => {
    if (actor !== "owner") return { reject: failure("not_permitted", "Only the owner may answer") };
    const record = ctx.record(ITEM_KIND, args.attentionId);
    if (!record) return { reject: failure("stale_origin", "The item is no longer available") };
    const item = readItem(record);
    if (item.state !== "open") return { reject: failure("stale_origin", "The item has already been resolved") };
    if (!item.answerable || !validAnswer(item, args.answer))
      return { reject: failure("invalid_args", "Answer is not one of this item's options") };
    const resolver = item.kind === "question" || item.kind === "approval" ? resolvers[item.kind] : undefined;
    // Uncertainty never authorizes a delivery. Resolver exceptions are deliberately not persisted.
    let current: ReturnType<OriginResolver["isCurrent"]> = { ok: false, reason: "task_ended" };
    try {
      if (resolver) current = resolver.isCurrent(item, ctx);
    } catch {
      /* Unknown is stale. */
    }
    if (!current.ok || !resolver) {
      const superseded = reduceItem(item, {
        type: "origin_closed",
        state: "superseded",
        at: ctx.at,
        resolvedByOwner: false,
        reason: current.ok ? "task_ended" : current.reason,
      });
      return {
        reject: failure("stale_origin", "The origin is no longer current", { reason: superseded.reason }),
        record: { records: [itemUpdate(record, superseded)] },
      };
    }
    const delivery = resolver.delivery(item, args.answer, ctx);
    if (!delivery.effect.preconditions?.length)
      return { reject: failure("invalid_args", "Delivery requires origin preconditions") };
    return {
      result: {},
      records: [itemUpdate(record, reduceItem(item, { type: "answer", at: ctx.at }))],
      changes: delivery.changes,
      effects: [delivery.effect],
    };
  });
}
