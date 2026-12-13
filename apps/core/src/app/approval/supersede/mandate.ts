import { isRequestKey } from "@talktalk/protocol";

import { decodeAction } from "../../../authz/action.ts";
import { mandateOf } from "../../../authz/mandate/persist.ts";
import { decide } from "../../../authz/pipeline/decide.ts";
import { decisionAudit } from "../../../authz/record.ts";
import { MANDATE_VERSION_PRECONDITION } from "../../../authz/register.ts";
import type { Redactor } from "../../../secrets/redaction.ts";
import type { Registry } from "../../../store/registry.ts";
import type { OutboxRow, ReadContext, Writes } from "../../../store/types.ts";
import { mergeWrites } from "../../../store/writes.ts";
import { updateRequest } from "../ack/journal.ts";
import { mapDecision } from "../answer/mapping.ts";
import { failed } from "../answer/move.ts";
import { identity, queue, ANSWER } from "../decide/gate.ts";
import { escalate } from "../decide/owner.ts";
import { WAIT, TT, prepare } from "../questions/routes.ts";
import { REQUEST, currentTask } from "../requests/intake.ts";

function redecide(ctx: ReadContext, registry: Registry, row: OutboxRow, redactor: Redactor): Writes {
  const key = row.preconditions[0]?.ref;
  if (
    !isRequestKey(key) ||
    row.preconditions.some(
      (p) => p.kind !== MANDATE_VERSION_PRECONDITION && !registry.precondition(p.kind)?.(ctx, p.ref, p.expected).ok,
    )
  )
    return {};
  const r = ctx.record(REQUEST, key);
  if (!r || r.fields["effectId"] !== row.id) return {};
  const o = identity(r),
    task = currentTask(ctx, o),
    mandate = mandateOf(task);
  if (!task || !mandate) return {};
  const action = decodeAction(r.fields["normalized"]),
    decision = decide({ action, mandate, secretFound: (t) => redactor.spans(t).length > 0 });
  const audit = decisionAudit({ decision, action, requestRef: key, mandateId: mandate.id, redactor });
  const id = r.fields["approvalId"],
    a = typeof id === "string" ? ctx.get("approval", id) : undefined;
  const offered = r.fields["availableDecisions"];
  let reply = mapDecision(decision.outcome === "allow" ? "allow_once" : "deny", offered);
  if (a) {
    const choice = a.fields["decision"];
    reply = a.state === "expired" ? mapDecision("deny", offered) : mapDecision(choice, offered);
    if (
      !reply ||
      (reply === "accept" && decision.outcome === "deny") ||
      (choice === "allow_for_task" && decision.outcome !== "allow" && !decision.options.includes("allow_for_task"))
    ) {
      return { changes: [failed(a, "decision_withdrawn")], audit: [audit] };
    }
  } else if (decision.outcome === "owner" || !reply) {
    return escalate(
      ctx,
      task,
      o,
      key,
      { op: "update", kind: REQUEST, id: key, fields: r.fields, expectedVersion: r.version, decider: audit.decider },
      decision,
      audit,
      redactor,
    );
  }
  const decider = a ? (a.state === "expired" ? "timer" : "owner") : audit.decider;
  const effect = queue(
    ctx,
    task,
    o,
    key,
    mandate.version,
    reply,
    decider,
    a?.id,
    a?.state === "expired" ? "expired" : "sending",
  );
  return {
    records: [updateRequest(r, { effectId: effect.id, decision: reply }, "code:relay.redecide")],
    effects: [effect],
    audit: [a ? { ...audit, decider, to: reply } : audit],
  };
}

// C1's claim path audits a mismatch but publishes no change event. Replace only
// queued intents in the very transaction that invalidates the mandate fence.
export function registerMandates(registry: Registry, redactor: Redactor) {
  registry.registerTransitionObserver("relay.mandate", (ctx, t) => {
    if (t.entity !== "task" || !t.from || !t.fieldsChanged.includes("mandate")) return {};
    const writes: Writes[] = [];
    for (const r of [...ctx.records(REQUEST), ...ctx.records(WAIT)]) {
      const id = r.fields["effectId"];
      if (typeof id !== "string" || r.fields["taskId"] !== t.id || r.fields["state"] !== "open") continue;
      const row = ctx.outbox(id);
      if (!row || (row.type !== ANSWER && row.type !== TT) || !["pending", "claimed"].includes(row.status)) continue;
      const p = row.preconditions.find((check) => check.kind === MANDATE_VERSION_PRECONDITION);
      if (!p || registry.precondition(p.kind)?.(ctx, p.ref, p.expected).ok !== false) continue;
      if (!r.fields["parts"]) {
        writes.push(redecide(ctx, registry, row, redactor));
        continue;
      }
      const gate = row.preconditions[0],
        task = currentTask(ctx, identity(r));
      if (gate && task && registry.precondition(gate.kind)?.(ctx, gate.ref, gate.expected).ok) {
        const effect = prepare(ctx, r, task);
        if (effect)
          writes.push({
            records: [
              {
                op: "update",
                kind: r.kind,
                id: r.id,
                expectedVersion: r.version,
                fields: { effectId: effect.id },
                decider: "code:relay.rebind",
              },
            ],
            effects: [effect],
          });
      }
    }
    return mergeWrites(...writes);
  });
}
