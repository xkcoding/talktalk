// What authz registers with the store (store README "Send gate"): the `mandate.version` precondition,
// and the template record kind with its migration (templates/template.ts; design.md D7).
// An effect for a subject is enqueued with `{kind: "mandate.version", ref: taskId, expected: version}`;
// in the transaction that would mark it in flight, a subject without a readable mandate, or whose
// mandate moved, supersedes the row: nothing is sent and the store audits the refusal (INV-AUTHZ-003).
import { isIdOf } from "@talktalk/protocol";

import type { PreconditionCheck, Registry } from "../store/registry.ts";
import { readMandate } from "./mandate/persist.ts";
import { registerTemplates } from "./templates/template.ts";

export const MANDATE_VERSION_PRECONDITION = "mandate.version";

export const checkMandateVersion: PreconditionCheck = (ctx, ref, expected) => {
  if (!isIdOf("task", ref)) return { ok: false, detail: "not_a_task_subject" };
  const mandate = readMandate(ctx, ref);
  if (mandate === undefined) return { ok: false, detail: "no_mandate" };
  return mandate.version === expected
    ? { ok: true }
    : { ok: false, detail: `mandate is at version ${mandate.version}` };
};

export function registerAuthz(registry: Registry): void {
  registry.registerPrecondition(MANDATE_VERSION_PRECONDITION, checkMandateVersion);
  registerTemplates(registry);
}
