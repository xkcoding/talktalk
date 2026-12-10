// Registry parity (design.md D2, INV-PROTOCOL-001): status.json and the protocol table must have
// equal key sets. Called by packages/protocol/test/status-parity.test.ts and by
// design/scripts/status.ts check. Imports nothing outside states/risks (no package dependencies).
import { RISKS } from "./risks.ts";
import { STATES, type Notify } from "./states.ts";

export type ParityProblemKind =
  | "entity-missing"
  | "owner-mismatch"
  | "state-missing"
  | "transition-missing"
  | "reason-missing"
  | "notify-mismatch"
  | "notify-when-mismatch"
  | "risk-missing"
  | "tier-mismatch";

export interface ParityProblem {
  readonly kind: ParityProblemKind;
  readonly key: string;
  /** The side that lacks the key. */
  readonly side: "status.json" | "protocol";
}

/** Comparable key sets of one side. */
interface Keys {
  readonly entities: Map<string, string>; // id -> owner
  readonly states: Set<string>;
  readonly transitions: Set<string>;
  readonly reasons: Set<string>;
  readonly notify: Map<string, { readonly notify: boolean; readonly conditional: boolean }>;
  readonly risks: Map<string, number>; // id -> tier
}

const emptyKeys = (): Keys => ({
  entities: new Map(),
  states: new Set(),
  transitions: new Set(),
  reasons: new Set(),
  notify: new Map(),
  risks: new Map(),
});

type Json = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
/** Entries without `$comment`-style keys. */
const entries = (value: unknown): [string, unknown][] =>
  isObject(value) ? Object.entries(value).filter(([key]) => !key.startsWith("$")) : [];
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function addState(keys: Keys, entity: string, state: string, to: readonly string[], reasons: readonly string[]) {
  keys.states.add(`${entity}.${state}`);
  for (const target of to) keys.transitions.add(`${entity}.${state}->${target}`);
  for (const reason of reasons) keys.reasons.add(`${entity}.${state}.${reason}`);
}

function protocolKeys(): Keys {
  const keys = emptyKeys();
  for (const [entity, spec] of Object.entries(STATES)) {
    keys.entities.set(entity, spec.owner);
    const states: Readonly<Record<string, { to: readonly string[]; reasons: readonly string[]; notify: Notify }>> =
      spec.states;
    for (const [state, s] of Object.entries(states)) {
      addState(keys, entity, state, s.to, s.reasons);
      keys.notify.set(`${entity}.${state}`, {
        notify: s.notify !== "never",
        conditional: typeof s.notify === "object",
      });
    }
  }
  for (const [risk, { tier }] of Object.entries(RISKS)) keys.risks.set(risk, tier);
  return keys;
}

function statusKeys(statusJson: unknown): Keys {
  const keys = emptyKeys();
  const root = isObject(statusJson) ? statusJson : {};
  for (const [entity, spec] of entries(root["entities"])) {
    if (!isObject(spec)) continue;
    keys.entities.set(entity, String(spec["owner"]));
    for (const [state, s] of entries(spec["states"])) {
      if (!isObject(s)) continue;
      addState(keys, entity, state, strings(s["to"]), strings(s["reasons"]));
      keys.notify.set(`${entity}.${state}`, {
        notify: s["notify"] === true,
        conditional: s["notifyWhen"] !== undefined,
      });
    }
  }
  for (const [risk, spec] of entries(root["risks"])) keys.risks.set(risk, isObject(spec) ? Number(spec["tier"]) : NaN);
  return keys;
}

function diffSets(
  kind: ParityProblemKind,
  status: ReadonlySet<string>,
  protocol: ReadonlySet<string>,
): ParityProblem[] {
  const problems: ParityProblem[] = [];
  for (const key of protocol) if (!status.has(key)) problems.push({ kind, key, side: "status.json" });
  for (const key of status) if (!protocol.has(key)) problems.push({ kind, key, side: "protocol" });
  return problems;
}

const prefixed = (ids: Iterable<string>) => new Set([...ids].map((id) => `risk.${id}`));

/** Every difference between `status.json` (parsed) and the protocol table; `[]` means parity. */
export function checkStatusParity(statusJson: unknown): ParityProblem[] {
  const status = statusKeys(statusJson);
  const protocol = protocolKeys();
  const problems: ParityProblem[] = [
    ...diffSets("entity-missing", new Set(status.entities.keys()), new Set(protocol.entities.keys())),
  ];
  for (const [entity, owner] of protocol.entities) {
    const other = status.entities.get(entity);
    if (other !== undefined && other !== owner) {
      problems.push({ kind: "owner-mismatch", key: `${entity} owner ${owner}`, side: "status.json" });
    }
  }
  problems.push(
    ...diffSets("state-missing", status.states, protocol.states),
    ...diffSets("transition-missing", status.transitions, protocol.transitions),
    ...diffSets("reason-missing", status.reasons, protocol.reasons),
  );
  for (const [key, want] of protocol.notify) {
    const got = status.notify.get(key);
    if (got === undefined) continue;
    if (got.notify !== want.notify) {
      problems.push({ kind: "notify-mismatch", key: `${key} notify`, side: want.notify ? "status.json" : "protocol" });
    } else if (got.conditional !== want.conditional) {
      const side = want.conditional ? "status.json" : "protocol";
      problems.push({ kind: "notify-when-mismatch", key: `${key} notifyWhen`, side });
    }
  }
  problems.push(...diffSets("risk-missing", prefixed(status.risks.keys()), prefixed(protocol.risks.keys())));
  for (const [risk, tier] of protocol.risks) {
    const other = status.risks.get(risk);
    if (other !== undefined && other !== tier) {
      problems.push({ kind: "tier-mismatch", key: `risk.${risk} tier ${tier}`, side: "status.json" });
    }
  }
  return problems;
}

export function formatParityProblem(problem: ParityProblem): string {
  return `parity: ${problem.key} missing in ${problem.side}`;
}

/** Numbers of keys compared (reported by `status:check` on success). */
export function parityCounts(): {
  entities: number;
  states: number;
  transitions: number;
  reasons: number;
  risks: number;
} {
  const keys = protocolKeys();
  return {
    entities: keys.entities.size,
    states: keys.states.size,
    transitions: keys.transitions.size,
    reasons: keys.reasons.size,
    risks: keys.risks.size,
  };
}
