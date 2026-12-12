// Policy templates per (repo, task kind) (spec "Policy templates per repo and task kind"; design.md
// D7): owner-edited, versioned, validated on save; a dispatch without a template is held for the owner.
// Validation is pure (a `TemplateBook` in, a new book and audit rows out); the store layer below keeps
// the current version of each (repo, kind) as one record of kind `authz.template` (task 1.4).
import {
  s,
  SLICE1_TASK_KINDS,
  TemplateBudget,
  TemplateScope,
  type RepoId,
  type TemplateId,
  type Timestamp,
} from "@talktalk/protocol";

import type { Registry } from "../../store/registry.ts";
import { recordTableSql } from "../../store/schema.ts";
import {
  OWNER,
  type AuditEntry,
  type JsonObject,
  type ReadContext,
  type RecordRow,
  type Snapshot,
  type Writes,
} from "../../store/types.ts";
import type { AuthzError } from "../errors.ts";
import { boundsProblem } from "../mandate/model.ts";
import { interpreterPrefix } from "../rules/interpreters.ts";
import { vettedPrefix } from "../rules/readonly.ts";
import type { CredentialConfirmation, Template, TemplateScopeValue, TemplateTaskKind } from "./model.ts";

export type TemplateBook = ReadonlyMap<string, Template>;
export const emptyBook = (): TemplateBook => new Map();

const keyOf = (repoId: RepoId, taskKind: TemplateTaskKind): string => `${repoId}:${taskKind}`;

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

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.toSorted().join("\0") === b.toSorted().join("\0");

function shapeProblem(draft: TemplateDraft): AuthzError | undefined {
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
function prefixProblem(scope: TemplateScopeValue): AuthzError | undefined {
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

// ─── Store (task 1.4) ────────────────────────────────────────────────────────────────────────────

/**
 * Record kind of a stored template: id `<repoId>:<taskKind>`; fields the current `Template` with its id as
 * `templateId` (the store reserves `id` and `version`); the template version is the record version.
 */
export const TEMPLATE_RECORD_KIND = "authz.template";
/** Module-private snapshot topic (not the protocol's `templates` topic of `TemplateRow` entities). */
export const TEMPLATES_TOPIC = "authz.templates";
const TEMPLATE_TABLE = "authz_templates";

/** The authz migration namespace and the template record kind (called by `registerAuthz`). */
export function registerTemplates(registry: Registry): void {
  registry.registerMigrations("authz", [{ version: 1, sql: recordTableSql(TEMPLATE_TABLE) }]);
  registry.registerRecordKind({ kind: TEMPLATE_RECORD_KIND, table: TEMPLATE_TABLE, topic: TEMPLATES_TOPIC });
}

const StoredTemplate = s.object({
  templateId: s.id("template"),
  repoId: s.id("repo"),
  taskKind: s.enum(SLICE1_TASK_KINDS),
  scope: TemplateScope,
  budget: TemplateBudget,
  credentialConfirmation: s.nullable(
    s.object({
      confirmationId: s.string({ min: 1, max: 128 }),
      tier: s.literal(3),
      credentialIds: s.array(s.id("cred"), { max: 64 }),
      at: s.timestamp(),
    }),
  ),
});
const ScopeExtras = s.object({
  tools: s.array(s.string({ min: 1, max: 128 }), { max: 256 }),
  externalEffects: s.array(s.string({ max: 64 }), { max: 64 }),
});

/**
 * A stored template is untrusted (review r8 #1): it must pass every save-time check again — bounds,
 * shape, the fail-closed prefix allowlist — and its credential confirmation must be exactly the tier-3
 * confirmation of its credential refs (none without refs). The problem, or `undefined`.
 */
function storedProblem(template: Template): AuthzError | undefined {
  const problem = boundsProblem(template) ?? shapeProblem(template) ?? prefixProblem(template.scope);
  if (problem !== undefined) return problem;
  const wanted = template.scope.secrets.map((secret) => secret.credentialId);
  const confirmation = template.credentialConfirmation;
  const consistent =
    wanted.length === 0
      ? confirmation === null
      : confirmation !== null && confirmation.tier === 3 && sameSet(confirmation.credentialIds, wanted);
  return consistent
    ? undefined
    : {
        code: "credential_confirmation_required",
        field: "credentialConfirmation",
        message: "stored confirmation does not cover the credential refs",
      };
}

/**
 * Id of the immutable record of one version (review r8 #2): `<repoId>:<taskKind>@v<n>`, inserted once
 * by the save that creates the version, never updated. The current version is the record `<repoId>:<taskKind>`.
 */
const versionId = (key: string, version: number): string => `${key}@v${version}`;
const isVersionRecord = (record: RecordRow): boolean => record.id.includes("@v");
const VersionField = s.object({ templateVersion: s.int({ min: 1 }) });

/**
 * The template a record holds, or `undefined` (fail closed) when it does not decode, does not pass the
 * save-time validation (review r8 #1), or its id is not the one its (repo, kind) and version give. The
 * current record's version is the record version; a version record's is its `templateVersion` field.
 */
function decodeTemplate(record: RecordRow): Template | undefined {
  const decoded = StoredTemplate.decode(record.fields);
  const extras = ScopeExtras.decode(Reflect.get(record.fields, "scope"));
  if (!decoded.ok || !extras.ok) return undefined;
  let version = record.version;
  if (isVersionRecord(record)) {
    const field = VersionField.decode(record.fields);
    if (!field.ok) return undefined;
    version = field.value.templateVersion;
  }
  const { templateId, ...rest } = decoded.value;
  const template: Template = { ...rest, id: templateId, version, scope: { ...rest.scope, ...extras.value } };
  const key = keyOf(template.repoId, template.taskKind);
  if (record.id !== (isVersionRecord(record) ? versionId(key, version) : key)) return undefined;
  return storedProblem(template) === undefined ? template : undefined;
}

/** The book of current versions the stored records hold; a record that does not decode is left out (its key holds). */
function bookOf(records: readonly RecordRow[]): TemplateBook {
  const book = new Map<string, Template>();
  for (const record of records) {
    if (record.kind !== TEMPLATE_RECORD_KIND || isVersionRecord(record)) continue;
    const template = decodeTemplate(record);
    if (template !== undefined) book.set(record.id, template);
  }
  return book;
}

/** Version `version` of the template for (repo, kind), from a snapshot of TEMPLATES_TOPIC (review r8 #2). */
export function templateVersionInSnapshot(
  snapshot: Snapshot,
  repoId: RepoId,
  taskKind: TemplateTaskKind,
  version: number,
): Template | undefined {
  const id = versionId(keyOf(repoId, taskKind), version);
  const record = snapshot.records.find((row) => row.kind === TEMPLATE_RECORD_KIND && row.id === id);
  return record === undefined ? undefined : decodeTemplate(record);
}

/** The current template for a dispatch, read from a store snapshot of TEMPLATES_TOPIC. */
export const templateInSnapshot = (snapshot: Snapshot, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup =>
  templateFor(bookOf(snapshot.records), repoId, taskKind);

/** The current template, read inside a transaction (the dispatch transaction of C11). */
export function templateInTransaction(ctx: ReadContext, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup {
  const record = ctx.record(TEMPLATE_RECORD_KIND, keyOf(repoId, taskKind));
  return templateFor(bookOf(record === undefined ? [] : [record]), repoId, taskKind);
}

export interface StoreSaveOptions extends SaveOptions {
  /** The version the owner edited (0: none yet); a different stored version is `stale_template`. */
  readonly expectedVersion?: number;
}

export type StoreSaveResult =
  | { readonly ok: true; readonly template: Template; readonly writes: Writes }
  | { readonly ok: false; readonly error: AuthzError };

const templateJson = (template: Template): JsonObject => ({
  templateId: template.id,
  repoId: template.repoId,
  taskKind: template.taskKind,
  scope: { ...template.scope },
  budget: { ...template.budget },
  credentialConfirmation: template.credentialConfirmation === null ? null : { ...template.credentialConfirmation },
});

/**
 * Validate `draft` against the stored version (saveTemplate, unchanged) and return the record writes:
 * the current record (an insert for the first version, else an update compare-and-set on the stored
 * version, so a save that raced another commits nothing) and the immutable record of the new version
 * (review r8 #2). Refused: everything saveTemplate refuses, a stored record that does not decode or
 * validate (`template_invalid`), and a stored version other than `expectedVersion`.
 */
export function saveTemplateWrites(ctx: ReadContext, draft: TemplateDraft, options: StoreSaveOptions): StoreSaveResult {
  const key = keyOf(draft.repoId, draft.taskKind);
  const record = ctx.record(TEMPLATE_RECORD_KIND, key);
  const stored = record === undefined ? undefined : decodeTemplate(record);
  if (record !== undefined && stored === undefined) {
    return {
      ok: false,
      error: { code: "template_invalid", field: "stored", message: "the stored template does not decode" },
    };
  }
  if (options.expectedVersion !== undefined && options.expectedVersion !== (record?.version ?? 0)) {
    return {
      ok: false,
      error: {
        code: "stale_template",
        field: "expectedVersion",
        message: `the template is at version ${record?.version ?? 0}, not ${options.expectedVersion}`,
      },
    };
  }
  const saved = saveTemplate(stored === undefined ? emptyBook() : new Map([[key, stored]]), draft, options);
  if (!saved.ok) return { ok: false, error: saved.error };
  const { template } = saved;
  const refs: JsonObject = { templateId: template.id, ...saved.audit[0]?.refs };
  const fields = templateJson(template);
  const write =
    record === undefined
      ? { op: "insert" as const, kind: TEMPLATE_RECORD_KIND, id: key, fields, decider: OWNER, refs }
      : {
          op: "update" as const,
          kind: TEMPLATE_RECORD_KIND,
          id: key,
          expectedVersion: record.version,
          fields,
          decider: OWNER,
          refs,
        };
  const history = {
    op: "insert" as const,
    kind: TEMPLATE_RECORD_KIND,
    id: versionId(key, template.version),
    fields: { ...fields, templateVersion: template.version },
    decider: OWNER,
    refs,
  };
  return { ok: true, template, writes: { records: [write, history] } };
}
