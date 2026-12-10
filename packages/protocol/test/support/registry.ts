// Invariant registry rules (design.md D9; spec "Invariant meta-test rule"). Extends testkit's
// checkInvariantRegistry (id format, duplicates, unregistered references) with field validation,
// owner resolution against openspec/changes, pending reporting and the strict slice mode.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** testkit's checks, passed in by the test files (only *.test.ts may import @talktalk/testkit). */
export interface Testkit {
  readonly checkInvariantRegistry: (
    invariants: readonly { readonly id: string; readonly statement: string }[],
    refs: ReadonlyMap<string, ReadonlySet<string>>,
  ) => readonly { readonly kind: string; readonly id: string; readonly file?: string }[];
  readonly collectInvariantRefs: (files: ReadonlyMap<string, string>) => ReadonlyMap<string, ReadonlySet<string>>;
}

const LAYERS = ["unit", "property", "integration", "contract", "e2e"] as const;
const CHANGE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ARCHIVED = /^\d{4}-\d{2}-\d{2}-(.+)$/;

export interface Changes {
  readonly active: ReadonlySet<string>;
  readonly archived: ReadonlySet<string>;
}

const dirs = (at: string): string[] =>
  existsSync(at)
    ? readdirSync(at, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];

/** Active changes are `openspec/changes/<id>/`; archived ones `openspec/changes/archive/<date>-<id>/`. */
export function readChanges(root: string): Changes {
  const dir = path.join(root, "openspec", "changes");
  const active = new Set(dirs(dir).filter((name) => name !== "archive"));
  const archived = new Set(dirs(path.join(dir, "archive")).flatMap((name) => ARCHIVED.exec(name)?.[1] ?? []));
  return { active, archived };
}

type Json = Readonly<Record<string, unknown>>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

function fieldProblems(entry: Json, id: string): string[] {
  const problems: string[] = [];
  const bad = (field: string) => problems.push(`invalid-field: ${id}.${field}`);
  if (typeof entry["statement"] !== "string" || entry["statement"].trim() === "") bad("statement");
  if (!LAYERS.some((layer) => layer === entry["layer"])) bad("layer");
  if (typeof entry["owner"] !== "string" || !CHANGE_ID.test(entry["owner"])) bad("owner");
  const slice = entry["slice"];
  if (typeof slice !== "number" || !Number.isInteger(slice) || slice < 1 || slice > 4) bad("slice");
  return problems;
}

export interface RegistryReport {
  readonly problems: string[];
  readonly pending: string[];
}

/**
 * `requireSlice`: every entry with `slice <= requireSlice` must be tested, pending or not
 * (`TT_INVARIANTS_REQUIRE_SLICE`).
 */
export function checkRegistry(
  entries: readonly unknown[],
  files: ReadonlyMap<string, string>,
  testkit: Testkit,
  changes: Changes,
  requireSlice?: number,
): RegistryReport {
  const refs = testkit.collectInvariantRefs(files);
  const problems: string[] = malformedRefs(files);
  const pending: string[] = [];
  const valid = entries.filter(isJson);
  for (const [index, entry] of entries.entries()) if (!isJson(entry)) problems.push(`invalid-field: [${index}]`);
  const withIds = valid.map((entry) => ({ entry, id: typeof entry["id"] === "string" ? entry["id"] : "" }));
  for (const problem of testkit.checkInvariantRegistry(
    withIds.map(({ entry, id }) => ({ id, statement: String(entry["statement"]) })),
    refs,
  )) {
    if (problem.kind === "untested") continue; // decided below, by owner status
    problems.push(
      problem.kind === "unregistered"
        ? `unregistered: ${problem.id} (${problem.file ?? ""})`
        : `${problem.kind}: ${problem.id}`,
    );
  }
  for (const { entry, id } of withIds) {
    const fields = fieldProblems(entry, id);
    problems.push(...fields);
    if (fields.length > 0) continue;
    const owner = String(entry["owner"]);
    const known = changes.active.has(owner) || changes.archived.has(owner);
    if (!known) problems.push(`unknown-owner: ${id} (${owner})`);
    if (refs.has(id)) continue;
    const strict = requireSlice !== undefined && Number(entry["slice"]) <= requireSlice;
    if (strict || changes.archived.has(owner)) problems.push(`untested: ${id}`);
    else if (known) pending.push(`pending: ${id} (${owner})`);
  }
  return { problems, pending };
}

/** Ids with a multi-segment area (`INV-AGENT-CONTRACT-001`) named by a test: `malformed-id`. */
function malformedRefs(files: ReadonlyMap<string, string>): string[] {
  const found = new Set<string>();
  for (const source of files.values()) {
    for (const match of source.matchAll(/\bINV-[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)+-\d{3}\b/g)) found.add(match[0]);
  }
  return [...found].map((id) => `malformed-id: ${id}`);
}

/** `TT_INVARIANTS_REQUIRE_SLICE=<n>` as a number, or undefined when unset or empty. */
export function requiredSlice(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const slice = Number(value);
  if (!Number.isInteger(slice) || slice < 1 || slice > 4)
    throw new Error(`TT_INVARIANTS_REQUIRE_SLICE must be 1-4, got "${value}"`);
  return slice;
}
