// Invariant registry check (ADR 0003 §2.4): every registered invariant has a test and every
// invariant a test names is registered. No coverage threshold; this replaces it.

export interface Invariant {
  readonly id: string;
  readonly statement: string;
}

export type RegistryProblem =
  | { readonly kind: "malformed-id"; readonly id: string }
  | { readonly kind: "duplicate-id"; readonly id: string }
  | { readonly kind: "untested"; readonly id: string }
  | { readonly kind: "unregistered"; readonly id: string; readonly file: string };

const INVARIANT_ID = /^INV-[A-Z][A-Z0-9]*-\d{3}$/;
const INVARIANT_REF = /\bINV-[A-Z][A-Z0-9]*-\d{3}\b/g;

/** Invariant ids referenced by each test file. */
export function collectInvariantRefs(files: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>();
  for (const [file, source] of files) {
    for (const match of source.matchAll(INVARIANT_REF)) {
      const referencing = refs.get(match[0]) ?? new Set<string>();
      referencing.add(file);
      refs.set(match[0], referencing);
    }
  }
  return refs;
}

export function checkInvariantRegistry(
  invariants: readonly Invariant[],
  refs: ReadonlyMap<string, ReadonlySet<string>>,
): RegistryProblem[] {
  const problems: RegistryProblem[] = [];
  const seen = new Set<string>();
  for (const { id } of invariants) {
    if (!INVARIANT_ID.test(id)) problems.push({ kind: "malformed-id", id });
    if (seen.has(id)) problems.push({ kind: "duplicate-id", id });
    seen.add(id);
    if (!refs.has(id)) problems.push({ kind: "untested", id });
  }
  for (const [id, files] of refs) {
    if (!seen.has(id)) for (const file of files) problems.push({ kind: "unregistered", id, file });
  }
  return problems;
}
