import type { NetworkDestination } from "../../../adapters/codex/decisions.ts";
import type { RequestEntry } from "../../../adapters/codex/request-state.ts";
import type { EventOf } from "../../../adapters/contract.ts";
import { jsonFields } from "../../../attention/records.ts";
import { mandateOf } from "../../../authz/mandate/persist.ts";
import type { NormalizeContext } from "../../../authz/normalize/fs.ts";
import { normalize } from "../../../authz/normalize/normalize.ts";
import { decide } from "../../../authz/pipeline/decide.ts";
import { decisionAudit } from "../../../authz/record.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import type { ReadContext, Writes } from "../../../store/types.ts";
import { intake, currentTask } from "../requests/intake.ts";
import { replace } from "../supersede/replace.ts";
import { queue } from "./gate.ts";
import { escalate } from "./owner.ts";

// C8 context is the authority for command, cwd and changes. A display summary is never executable.
function input(entry: RequestEntry | undefined, destination?: NetworkDestination) {
  if (!entry || !entry.decisionsValid || entry.context.redacted || entry.context.problems.length) return undefined;
  const { command, cwd, network, changes } = { ...entry.context.item, ...entry.context.request };
  if (entry.method === "item/fileChange/requestApproval")
    return {
      type: "file_change",
      cwd,
      changes: changes?.map(({ path, kind }) =>
        kind.type === "update" && kind.move_path
          ? { path, kind: "move", movePath: kind.move_path }
          : { path, kind: kind.type },
      ),
    };
  if (entry.method === "item/permissions/requestApproval") return { type: "permissions", cwd };
  if (entry.method !== "item/commandExecution/requestApproval") return undefined;
  if (!network) return entry.network ? undefined : { type: "command", cwd, command };
  if (
    !destination ||
    destination.port === null ||
    destination.host !== network.host ||
    destination.protocol !== network.protocol
  )
    return undefined;
  return command
    ? { type: "command", cwd, command, networkApprovalContext: destination }
    : { type: "network", cwd, ...destination };
}

export function receive(
  ctx: ReadContext,
  event: EventOf<"request.opened">,
  env: NormalizeContext,
  entry?: RequestEntry,
  redactor = new Redactor(),
  destination?: NetworkDestination,
): Writes {
  const received = intake(ctx, event, entry, redactor),
    record = received.records?.[0];
  const task = currentTask(ctx, event.origin);
  if (!task || record?.op !== "insert") return received;
  const mandate = mandateOf(task),
    key = event.requestKey;
  const normalized = normalize(input(entry, destination), env);
  const action = normalized.ok ? normalized.action : undefined;
  const decision = decide({ action: normalized, mandate, secretFound: (text) => redactor.spans(text).length > 0 });
  const audit = decisionAudit({ decision, action, requestRef: key, mandateId: mandate?.id ?? null, redactor });
  const safe = redactor.data(action ?? null);
  const fields = { ...record.fields, normalizedActionRef: key, normalized: safe.ok ? safe.value : null };
  const reply = decision.outcome === "allow" ? "accept" : "decline";
  if (
    !mandate ||
    decision.outcome === "owner" ||
    (Array.isArray(record.fields?.["availableDecisions"]) && !record.fields["availableDecisions"].includes(reply))
  ) {
    return replace(
      ctx,
      event,
      escalate(ctx, task, event.origin, key, { ...record, fields }, decision, audit, redactor),
    );
  }
  const effect = queue(ctx, task, event.origin, key, mandate.version, reply, audit.decider);
  return replace(ctx, event, {
    records: [{ ...record, fields: { ...fields, effectId: effect.id, decision: reply } }],
    effects: [effect],
    audit: [
      audit,
      {
        entity: "trace",
        id: task.id,
        to: reply,
        decider: audit.decider,
        refs: jsonFields({ requestKey: key, action: audit.refs?.["action"] }),
      },
    ],
  });
}
