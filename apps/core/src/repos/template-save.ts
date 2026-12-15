import { COMMANDS } from "@talktalk/protocol";

import { protocolCode } from "../authz/errors.ts";
import { saveTemplateWrites } from "../authz/templates/store.ts";
import { failure } from "../store/errors.ts";
import type { Handler, JsonObject, RecordOp } from "../store/types.ts";
import { REPO, TEMPLATE } from "./records.ts";

export const saveTemplate: Handler<JsonObject> = (ctx) => {
  const args = COMMANDS["template.save"].args.decode(ctx.command.args);
  if (!args.ok) return { reject: failure("invalid_args", args.reason, { field: args.path }) };
  const { template, credentialConfirmation } = args.value;
  if (!ctx.record(REPO, template.repoId)) return { reject: failure("not_found", "Unknown repository") };
  const draft = { ...template, scope: { ...template.scope, tools: [], externalEffects: [] } };
  const saved = saveTemplateWrites(ctx, draft, {
    actor: ctx.command.actor,
    at: ctx.at,
    newId: () => ctx.newId("template"),
    ...(credentialConfirmation && {
      confirmation: { ...credentialConfirmation, confirmationId: ctx.command.commandId },
    }),
  });
  if (!saved.ok) {
    const { error } = saved;
    return {
      reject: failure(protocolCode(error), error.message, {
        field: error.field ? "template." + error.field : "template",
      }),
    };
  }
  const { id, version, repoId, taskKind, budget } = saved.template;
  const current = ctx.record(TEMPLATE, id);
  // C9 keys by repo and kind. The public mirror instead keys by template id.
  if (current && (current.fields["repoId"] !== repoId || current.fields["taskKind"] !== taskKind)) {
    return { reject: failure("invalid_args", "Template id already in use", { field: "template.templateId" }) };
  }
  const data = {
    kind: TEMPLATE,
    id,
    decider: "owner",
    fields: { repoId, taskKind, scope: template.scope, budget, templateVersion: version },
  };
  const mirror: RecordOp = current
    ? { ...data, op: "update", expectedVersion: current.version }
    : { ...data, op: "insert" };
  return { ...saved.writes, result: { templateId: id, version }, records: [...(saved.writes.records ?? []), mirror] };
};
