// Owner-only mandate changes (spec "Mandates are widened only by the owner"; INV-AUTHZ-003). Every
// change is computed inside the caller's `commit()` handler from the rows it reads: the subject row is
// updated with compare-and-set on its version, the mandate version moves by exactly one, and an audit
// row names the owner and the reference (owner command or approval). Any other actor is refused and the
// refusal is audited with that actor (the store records the command's actor on the row).
import type { TaskId } from "@talktalk/protocol";

import { OWNER, type JsonObject, type ReadContext, type Writes } from "../../store/types.ts";
import type { AuthzError } from "../errors.ts";
import { boundsProblem, type Mandate } from "./model.ts";
import { MANDATE_FIELD, mandateAudit, mandateJson, mandateOf } from "./persist.ts";

export const OWNER_ONLY_RULE = "rule:authz.mandate.owner-only";

export interface ChangeRequest {
  readonly taskId: TaskId;
  /** The mandate version the owner saw; a different current version is `stale_mandate`. */
  readonly expectedVersion: number;
  /** The command's actor; only `owner` may change a mandate. */
  readonly actor: string;
  /** The owner command id or approval id the change comes from (recorded in the audit row). */
  readonly ref: string;
}

export type MandateChange =
  | { readonly ok: true; readonly mandate: Mandate; readonly writes: Writes }
  | { readonly ok: false; readonly error: AuthzError; readonly writes: Writes };

/** What a change does to the mandate, or why it cannot. `version` is set by `changeMandate`. */
export type Apply = (mandate: Mandate) => Mandate | AuthzError;

const isError = (value: Mandate | AuthzError): value is AuthzError => "code" in value && "message" in value;

function refused(error: AuthzError, request: ChangeRequest, op: string, mandateId: string | undefined): MandateChange {
  return {
    ok: false,
    error,
    writes: {
      audit: [
        {
          entity: "mandate",
          id: mandateId ?? request.taskId,
          reason: `refused:${error.code}`,
          decider: OWNER_ONLY_RULE,
          refs: { taskId: request.taskId, actor: request.actor, op, ref: request.ref },
        },
      ],
    },
  };
}

/** The shared path of every mandate change: owner check, read, CAS, bounds, version + 1, audit. */
export function changeMandate(
  ctx: ReadContext,
  request: ChangeRequest,
  op: string,
  apply: Apply,
  refs: JsonObject = {},
): MandateChange {
  const row = ctx.get("task", request.taskId);
  const current = mandateOf(row);
  if (request.actor !== OWNER) {
    const error: AuthzError = {
      code: "not_owner",
      message: `only the owner changes a mandate (actor ${request.actor})`,
    };
    return refused(error, request, op, current?.id);
  }
  if (row === undefined || current === undefined) {
    return refused(
      { code: "no_mandate", message: `task ${request.taskId} has no readable mandate` },
      request,
      op,
      undefined,
    );
  }
  if (current.version !== request.expectedVersion) {
    const message = `mandate is at version ${current.version}, expected ${request.expectedVersion}`;
    return { ok: false, error: { code: "stale_mandate", message }, writes: {} };
  }
  const applied = apply(current);
  if (isError(applied)) return refused(applied, request, op, current.id);
  const next: Mandate = { ...applied, version: current.version + 1 };
  const bounds = boundsProblem(next);
  if (bounds !== undefined) return refused(bounds, request, op, current.id);
  return {
    ok: true,
    mandate: next,
    writes: {
      changes: [
        {
          op: "update",
          entity: "task",
          id: request.taskId,
          expectedVersion: row.version,
          fields: { [MANDATE_FIELD]: mandateJson(next) },
          decider: OWNER,
          refs: { mandateId: next.id, mandateVersion: next.version },
        },
      ],
      audit: [mandateAudit(next, current.version, op, OWNER, { ref: request.ref, ...refs })],
    },
  };
}

/** Owner edits of a running task's mandate (each only widens or confirms; nothing narrows silently). */
export type MandateEdit =
  | { readonly op: "add_write_path"; readonly path: string }
  | { readonly op: "add_read_path"; readonly path: string }
  | { readonly op: "add_exec_allow"; readonly argv: readonly string[] }
  | { readonly op: "add_network_host"; readonly host: string }
  | { readonly op: "confirm_intent" };

const add = <T>(list: readonly T[], item: T, same: (a: T) => boolean): readonly T[] =>
  list.some(same) ? list : [...list, item];

function applyEdit(edit: MandateEdit): Apply {
  return (mandate) => {
    const scope = mandate.scope;
    switch (edit.op) {
      case "add_write_path":
      case "add_read_path": {
        if (!edit.path.startsWith("/")) return { code: "template_invalid", message: "paths must be absolute" };
        const key = edit.op === "add_write_path" ? "writePaths" : "readPaths";
        return { ...mandate, scope: { ...scope, [key]: add(scope[key], edit.path, (p) => p === edit.path) } };
      }
      case "add_exec_allow": {
        const same = (argv: readonly string[]) => argv.join("\0") === edit.argv.join("\0");
        return {
          ...mandate,
          scope: { ...scope, exec: { ...scope.exec, allow: add(scope.exec.allow, edit.argv, same) } },
        };
      }
      case "add_network_host": {
        const hosts = add(scope.network.hosts, edit.host, (h) => h === edit.host);
        return { ...mandate, scope: { ...scope, network: { ...scope.network, hosts } } };
      }
      case "confirm_intent":
        break;
    }
    return { ...mandate, intent: "explicit" };
  };
}

/** An owner edit of the mandate (or an attempt by anyone else, which is refused and audited). */
export function editMandate(ctx: ReadContext, request: ChangeRequest & { readonly edit: MandateEdit }): MandateChange {
  return changeMandate(ctx, request, request.edit.op, applyEdit(request.edit));
}
