// Templates in the core store (design.md D7; task 1.4; review r8). One current record per (repo, task
// kind) and one immutable record per version, of module record kind `authz.template`. Stored data is
// untrusted: every read decodes and re-runs the save-time validation, and unreadable SQL fields are a
// hold (read) or `template_invalid` (save), never a throw.
import { s, SLICE1_TASK_KINDS, TemplateBudget, TemplateScope, type RepoId } from "@talktalk/protocol";

import type { Registry } from "../../store/registry.ts";
import { recordTableSql } from "../../store/schema.ts";
import {
  OWNER,
  type JsonObject,
  type ReadContext,
  type RecordRow,
  type Snapshot,
  type Writes,
} from "../../store/types.ts";
import type { AuthzError } from "../errors.ts";
import { boundsProblem } from "../mandate/model.ts";
import type { Template, TemplateTaskKind } from "./model.ts";
import {
  emptyBook,
  keyOf,
  prefixProblem,
  sameSet,
  saveTemplate,
  shapeProblem,
  templateFor,
  type SaveOptions,
  type TemplateBook,
  type TemplateDraft,
  type TemplateLookup,
} from "./template.ts";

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

/**
 * Stored fields the store's JSON decoder cannot read (legacy or corrupt SQL: `null`, an array, a
 * string, invalid JSON) make it throw a SyntaxError or TypeError while building a row (review r8 #3).
 * At the authz boundary that is a template that cannot be read: a hold, or `template_invalid`.
 */
function readStored<T>(read: () => T, unreadable: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return unreadable();
    throw error;
  }
}

const hold = (repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup => templateFor(emptyBook(), repoId, taskKind);

/** The store's snapshot read (a structural type, so authz does not depend on the Store class). */
interface SnapshotSource {
  snapshot(topics: readonly string[]): Snapshot;
}

/** The current template for a dispatch, read from the store; an unreadable topic is a hold (review r8 #3). */
export const templateInStore = (store: SnapshotSource, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup =>
  readStored(
    () => templateInSnapshot(store.snapshot([TEMPLATES_TOPIC]), repoId, taskKind),
    () => hold(repoId, taskKind),
  );

/** Version `version` of the template, read from the store; `undefined` when absent or unreadable. */
export const templateVersionInStore = (
  store: SnapshotSource,
  repoId: RepoId,
  taskKind: TemplateTaskKind,
  version: number,
): Template | undefined =>
  readStored(
    () => templateVersionInSnapshot(store.snapshot([TEMPLATES_TOPIC]), repoId, taskKind, version),
    () => undefined,
  );

/** The current template for a dispatch, read from a store snapshot of TEMPLATES_TOPIC. */
export const templateInSnapshot = (snapshot: Snapshot, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup =>
  templateFor(bookOf(snapshot.records), repoId, taskKind);

/** The current template, read inside a transaction (the dispatch transaction of C11). */
export function templateInTransaction(ctx: ReadContext, repoId: RepoId, taskKind: TemplateTaskKind): TemplateLookup {
  return readStored(
    () => {
      const record = ctx.record(TEMPLATE_RECORD_KIND, keyOf(repoId, taskKind));
      return templateFor(bookOf(record === undefined ? [] : [record]), repoId, taskKind);
    },
    () => hold(repoId, taskKind),
  );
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
  const read = readStored<{ readonly record: RecordRow | undefined } | undefined>(
    () => ({ record: ctx.record(TEMPLATE_RECORD_KIND, key) }),
    () => undefined,
  );
  if (read === undefined) {
    return {
      ok: false,
      error: { code: "template_invalid", field: "stored", message: "the stored template cannot be read" },
    };
  }
  const { record } = read;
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
