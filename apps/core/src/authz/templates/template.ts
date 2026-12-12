// Policy templates per (repo, task kind) (spec "Policy templates per repo and task kind"; design.md
// D7): owner-edited, versioned, validated on save; a dispatch without a template is held for the owner.
// Validation is pure (a `TemplateBook` in, a new book and audit rows out); templates/store.ts keeps the
// templates in the core store (task 1.4).
import { TemplateBudget, TemplateScope, type RepoId, type TemplateId, type Timestamp } from "@talktalk/protocol";

import { OWNER, type AuditEntry } from "../../store/types.ts";
import type { AuthzError } from "../errors.ts";
import { boundsProblem } from "../mandate/model.ts";
import { interpreterPrefix } from "../rules/interpreters.ts";
import { vettedPrefix } from "../rules/readonly.ts";
import type { CredentialConfirmation, Template, TemplateScopeValue, TemplateTaskKind } from "./model.ts";

export type TemplateBook = ReadonlyMap<string, Template>;
export const emptyBook = (): TemplateBook => new Map();

export const keyOf = (repoId: RepoId, taskKind: TemplateTaskKind): string => `${repoId}:${taskKind}`;

export interface TemplateDraft {
  readonly templateId?: TemplateId;
  readonly repoId: RepoId;
  readonly taskKind: TemplateTaskKind;
  readonly scope: TemplateScopeValue;
  readonly budget: Template["budget"];
}

export interface SaveOptions {
  readonly actor: string;
  readonly newId: () => TemplateId;
  readonly at: Timestamp;
  /** The owner's tier-3 confirmation of the credential refs, from the owner command. */
  readonly confirmation?: Omit<CredentialConfirmation, "at">;
}

export type SaveResult =
  | {
      readonly ok: true;
      readonly book: TemplateBook;
      readonly template: Template;
      readonly audit: readonly AuditEntry[];
    }
  | { readonly ok: false; readonly book: TemplateBook; readonly error: AuthzError };

export const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.toSorted().join("\0") === b.toSorted().join("\0");

export function shapeProblem(draft: TemplateDraft): AuthzError | undefined {
  for (const [name, decoded] of [
    ["scope", TemplateScope.decode(draft.scope)],
    ["budget", TemplateBudget.decode(draft.budget)],
  ] as const) {
    if (!decoded.ok) {
      return {
        code: "template_invalid",
        field: `${name}.${decoded.path}`,
        message: `${name}.${decoded.path}: ${decoded.reason}`,
      };
    }
  }
  return undefined;
}

/** Fail-closed (review #3): every prefix entry must be a vetted read-only invocation. */
export function prefixProblem(scope: TemplateScopeValue): AuthzError | undefined {
  const index = scope.prefixAllowlist.findIndex((entry) => !vettedPrefix(entry));
  if (index === -1) return undefined;
  const prefix = scope.prefixAllowlist[index] ?? [];
  const entry = prefix.join(" ");
  const field = `scope.prefixAllowlist[${index}]`;
  return interpreterPrefix(prefix)
    ? {
        code: "interpreter_in_prefix_allowlist",
        field,
        message: `"${entry}" can run other code; interpreters are never allowed by prefix (INV-AUTHZ-002)`,
      }
    : {
        code: "prefix_not_vetted",
        field,
        message: `"${entry}" is not a vetted read-only invocation (rules/readonly.ts); allow its exact argv instead`,
      };
}

function confirmationFor(
  draft: TemplateDraft,
  existing: Template | undefined,
  options: SaveOptions,
): CredentialConfirmation | null | AuthzError {
  const wanted = draft.scope.secrets.map((secret) => secret.credentialId);
  if (wanted.length === 0) return null;
  const given = options.confirmation;
  if (given !== undefined && given.tier === 3 && sameSet(given.credentialIds, wanted))
    return { ...given, at: options.at };
  const kept = existing?.credentialConfirmation;
  if (given === undefined && kept != null && sameSet(kept.credentialIds, wanted)) return kept;
  return {
    code: "credential_confirmation_required",
    field: "scope.secrets",
    message: "credential refs need an explicit owner confirmation at tier 3 covering exactly these refs",
  };
}

/**
 * Validate and store a template version. Refused: a non-owner actor, a malformed shape, maxFixRounds
 * above 2, external effects, an interpreter in the prefix allowlist, credential refs without the
 * owner's tier-3 confirmation. On refusal the book is returned unchanged.
 */
export function saveTemplate(book: TemplateBook, draft: TemplateDraft, options: SaveOptions): SaveResult {
  const refuse = (error: AuthzError): SaveResult => ({ ok: false, book, error });
  if (options.actor !== OWNER) return refuse({ code: "not_owner", message: "only the owner edits templates" });
  const key = keyOf(draft.repoId, draft.taskKind);
  const existing = book.get(key);
  if (draft.templateId !== undefined && existing !== undefined && existing.id !== draft.templateId) {
    return refuse({
      code: "template_invalid",
      field: "templateId",
      message: "another template holds this repo and kind",
    });
  }
  const problem = boundsProblem(draft) ?? shapeProblem(draft) ?? prefixProblem(draft.scope);
  if (problem !== undefined) return refuse(problem);
  const confirmation = confirmationFor(draft, existing, options);
  if (confirmation !== null && "code" in confirmation) return refuse(confirmation);
  const template: Template = {
    id: existing?.id ?? draft.templateId ?? options.newId(),
    version: (existing?.version ?? 0) + 1,
    repoId: draft.repoId,
    taskKind: draft.taskKind,
    scope: draft.scope,
    budget: draft.budget,
    credentialConfirmation: confirmation,
  };
  const audit: AuditEntry = {
    entity: "template",
    id: template.id,
    from: existing === undefined ? null : `v${existing.version}`,
    to: `v${template.version}`,
    reason: "saved",
    decider: OWNER,
    refs: {
      repoId: template.repoId,
      taskKind: template.taskKind,
      ...(confirmation === null
        ? {}
        : {
            credentialConfirmation: {
              confirmationId: confirmation.confirmationId,
              tier: 3,
              credentialIds: confirmation.credentialIds,
            },
          }),
    },
  };
  return { ok: true, book: new Map([...book, [key, template]]), template, audit: [audit] };
}

/** Why a dispatch is held: no template for (repo, kind). One owner item per dedupe key. */
export interface TemplateHold {
  readonly reason: "template_missing";
  readonly repoId: RepoId;
  readonly taskKind: TemplateTaskKind;
  readonly dedupeKey: string;
}

export type TemplateLookup =
  | { readonly ok: true; readonly template: Template }
  | { readonly ok: false; readonly hold: TemplateHold };

/** The template a dispatch uses; none means hold for the owner (no default scope is invented). */
export function templateFor(book: TemplateBook, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup {
  const template = book.get(keyOf(repoId, taskKind));
  if (template !== undefined) return { ok: true, template };
  return {
    ok: false,
    hold: { reason: "template_missing", repoId, taskKind, dedupeKey: `template_missing:${repoId}:${taskKind}` },
  };
}
