import type { CommandId } from "@talktalk/protocol";

import { factHandler } from "../../../store/outbox-rules.ts";
import type { Registry } from "../../../store/registry.ts";
import { answerEffectIds } from "../ack/journal.ts";
import { ANSWER } from "../decide/gate.ts";
import { REQUEST } from "../requests/intake.ts";
import { failEffect } from "./failure.ts";

// C7 catch-up must finish applying the durable journal through written/observe before this hook.
// Recovery may itself crash between replay, marking the delivery and resolving the outbox.
export function registerRecovery(registry: Registry, next: () => CommandId) {
  registry.registerResolver(ANSWER, (ctx, row, key) => {
    if (typeof key !== "string") return { confirmed: false };
    const r = ctx.record(REQUEST, key);
    if (!r || !answerEffectIds(r).includes(row.id)) return { confirmed: false };
    const wrote = r.fields["answeredOutboxId"] === row.id && Number(r.fields["claimEpoch"]) + 1 === row.claimEpoch;
    if (!wrote && row.reason !== "crash" && r.fields["state"] !== "resolved") return { confirmed: false };
    return { confirmed: true, outcome: wrote ? "done" : "failed", ref: wrote ? "journal:out" : "journal:no_write" };
  });
  registry.registerRecoveryHook("relay", 90, async (recovery) => {
    const actor = "module:relay";
    const snapshot = await recovery.commit(
      { actor, name: "relay.after_catchup", commandId: next(), args: {} },
      (ctx) => {
        const pending = ctx.records(REQUEST).flatMap((r) =>
          answerEffectIds(r).flatMap((id) => {
            const row = ctx.outbox(id);
            return row?.type === ANSWER &&
              row.status === "unknown" &&
              (row.reason === "crash" || r.fields["answeredOutboxId"] === id || r.fields["state"] === "resolved")
              ? [{ key: r.id, id: row.id }]
              : [];
          }),
        );
        return { result: pending };
      },
    );
    if (!snapshot.ok) throw Error("relay recovery scan failed");
    for (const { id, key } of snapshot.value) {
      const result = await recovery.commit(
        { actor, name: "relay.resolve", commandId: next(), args: { id, key } },
        (ctx) => {
          const fact = factHandler(registry, id, key)(ctx);
          if ("reject" in fact) return fact;
          const effect = ctx.outbox(id);
          return effect && fact.result.status === "failed"
            ? { ...fact, ...failEffect(ctx, effect, "never_written") }
            : fact;
        },
      );
      if (!result.ok) throw Error("relay recovery resolution failed");
    }
  });
}
