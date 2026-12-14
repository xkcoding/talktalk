import { isRequestKey } from "@talktalk/protocol";

import { mandateOf } from "../../../authz/mandate/persist.ts";
import type { Registry } from "../../../store/registry.ts";
import type { Change } from "../../../store/types.ts";
import { resume, updateRequest } from "../ack/journal.ts";
import { mapDecision } from "../answer/mapping.ts";
import { move } from "../answer/move.ts";
import { identity, queue } from "../decide/gate.ts";
import { REQUEST, currentTask } from "../requests/intake.ts";

export function registerExpiry(registry: Registry) {
  registry.registerTimerHandler("approval.expiry", (ctx, timer) => {
    const a = ctx.get("approval", timer.subject);
    if (!a || a.state !== "pending" || a.fields["deadline"] !== timer.dueAt) return {};
    const o = identity(a),
      task = currentTask(ctx, o),
      key = a.fields["requestKey"];
    const r = isRequestKey(key) ? ctx.record(REQUEST, key) : undefined;
    if (!task) return { changes: [move(a, "superseded", "timer", "task_ended")] };
    const changes: Change[] = [move(a, "expired", "timer", "timeout")];
    resume(ctx, o, changes);
    const mandate = mandateOf(task);
    if (
      !mandate ||
      !r ||
      !isRequestKey(key) ||
      r.fields["state"] !== "open" ||
      r.fields["approvalId"] !== a.id ||
      !mapDecision("deny", r.fields["availableDecisions"])
    )
      return { changes };
    const effect = queue(ctx, task, o, key, mandate.version, "decline", "timer", a.id, "expired");
    return {
      changes,
      records: [updateRequest(r, { effectId: effect.id, decision: "decline" }, "timer")],
      effects: [effect],
    };
  });
}
