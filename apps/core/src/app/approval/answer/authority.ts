import { isIdOf } from "@talktalk/protocol";

import type { DecisionAuthorization } from "../../../adapters/codex/decisions.ts";
import type { RequestEntry } from "../../../adapters/codex/request-state.ts";
import { checkOrigin, refuse, type EffectContext, type OpResult } from "../../../adapters/contract.ts";
import { decodeAction } from "../../../authz/action.ts";
import type { Store } from "../../../store/store.ts";
import { ANSWER, identity } from "../decide/gate.ts";
import { REQUEST } from "../requests/intake.ts";
import { payload } from "./mapping.ts";

// C8 asks once before entering sending and again just before rendering. Re-read
// the original effect and all fences. Never infer the decider from a wire frame.
export function authorize(
  store: Store,
  entry: RequestEntry,
  effect: EffectContext,
): Promise<OpResult<DecisionAuthorization>> {
  return store.transact<OpResult<DecisionAuthorization>>("relay.authorize", "module:relay", (_scope, ctx) => {
    const denied = { value: refuse("invalid_origin", "relay_gate", entry.requestKey) };
    const row = ctx.outbox(effect.outboxId),
      r = ctx.record(REQUEST, entry.requestKey);
    if (
      !row ||
      !r ||
      row.type !== ANSWER ||
      row.status !== "in_flight" ||
      row.claimEpoch !== effect.claimEpoch ||
      r.fields["effectId"] !== row.id ||
      checkOrigin(identity(r), effect) ||
      entry.method !== r.fields["method"] ||
      row.preconditions.some((p) => !store.registry.precondition(p.kind)?.(ctx, p.ref, p.expected).ok)
    )
      return denied;
    const parsed = payload.decode(row.payload);
    if (!parsed.ok) return denied;
    const { conditions, answer, decider } = parsed.value;
    if (
      answer.requestKey !== entry.requestKey ||
      effect.preconditions.requestKey !== entry.requestKey ||
      effect.preconditions.controlVersion !== conditions.controlVersion ||
      effect.preconditions.mandateVersion !== conditions.mandateVersion
    )
      return denied;
    if (answer.kind === "answers")
      return decider === "owner" && entry.authorizedDecision === "answers"
        ? { value: { ok: true, value: { kind: "answers", by: "owner", answers: answer.answers } } }
        : denied;
    const id = r.fields["approvalId"],
      approval = typeof id === "string" ? ctx.get("approval", id) : undefined;
    // Keep the full rule/grant reference on the durable effect. State is
    // only a consistency check, never the source of the decision.
    let by: DecisionAuthorization["by"];
    if (decider === "owner" && approval?.state === "sending" && approval.fields["decidedBy"] === "owner") by = "owner";
    else if (decider === "timer" && approval?.state === "expired" && answer.decision === "decline") by = "timer";
    else if (!id && decider.startsWith("rule:") && decider.length > 5) by = "rule";
    else if (!id && decider.startsWith("grant:") && isIdOf("grant", decider.slice(6)) && answer.decision === "accept")
      by = "grant";
    else return denied;
    if (entry.authorizedDecision !== answer.decision || r.fields["decision"] !== answer.decision) return denied;
    if (entry.method === "item/permissions/requestApproval" && entry.permissions && answer.decision === "accept") {
      if (by !== "owner" || JSON.stringify(entry.permissions) !== JSON.stringify(r.fields["permissions"]))
        return denied;
      const { network, fileSystem } = entry.permissions;
      return {
        value: {
          ok: true,
          value: {
            kind: "permissions",
            by,
            scope: "turn",
            permissions: { ...(network ? { network } : {}), ...(fileSystem ? { fileSystem } : {}) },
          },
        },
      };
    }
    const net = decodeAction(r.fields["normalized"])?.network;
    const wire = entry.context.request.network;
    const network = net ?? (wire ? { ...wire, port: null } : undefined);
    return {
      value: {
        ok: true,
        value: {
          kind: "decision",
          decision: answer.decision,
          by,
          ...(network ? { network, releasesDestination: true } : {}),
        },
      },
    };
  });
}
