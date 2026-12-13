// The state table (design.md D1): every display entity, its states, allowed transitions, reason
// codes and notification semantics. Types, the transition guard, notify rules and the status.json
// parity check derive from this one table. Imports nothing outside states/risks/guard/notify/parity
// (design/scripts/status.ts imports parity.ts with no package dependencies).

/** Registered notify predicate ids (Slice 1: one). */
export const PREDICATE_IDS = ["ci_green"] as const;
export type PredicateId = (typeof PREDICATE_IDS)[number];

/** `never`, `always`, or conditional: true if any listed reason or predicate holds. */
export type Notify =
  | "never"
  | "always"
  | { readonly onlyReasons?: readonly string[]; readonly onlyWhen?: readonly PredicateId[] };

interface StateSpec {
  readonly to: readonly string[];
  readonly reasons: readonly string[];
  readonly notify: Notify;
}

interface EntitySpec {
  readonly owner: "core" | "shell";
  readonly states: Readonly<Record<string, StateSpec>>;
}

const N = "never";
const A = "always";

export const STATES = {
  bot: {
    owner: "core",
    states: {
      idle: { to: ["working", "needs_owner", "error", "model_unavailable"], reasons: [], notify: N },
      working: { to: ["idle", "needs_owner", "error", "model_unavailable"], reasons: [], notify: N },
      needs_owner: { to: ["working", "idle", "error"], reasons: [], notify: A },
      error: { to: ["working", "idle"], reasons: [], notify: A },
      model_unavailable: { to: ["idle", "working"], reasons: ["quota", "provider"], notify: N },
    },
  },
  conversation: {
    owner: "core",
    states: {
      idle: { to: ["streaming"], reasons: [], notify: N },
      streaming: { to: ["idle", "stopped", "failed", "reconnecting"], reasons: [], notify: N },
      stopped: { to: ["streaming"], reasons: ["kept"], notify: N },
      failed: { to: ["streaming"], reasons: ["network", "provider"], notify: N },
      reconnecting: { to: ["streaming", "failed"], reasons: [], notify: N },
    },
  },
  task: {
    owner: "core",
    states: {
      queued: { to: ["running", "cancelled", "failed", "outcome_unknown"], reasons: [], notify: N },
      running: {
        to: ["waiting_approval", "blocked", "verifying", "failed", "cancelled", "outcome_unknown"],
        reasons: [],
        notify: N,
      },
      waiting_approval: { to: ["running", "failed", "cancelled", "outcome_unknown"], reasons: [], notify: A },
      blocked: {
        to: ["running", "failed", "cancelled", "outcome_unknown"],
        reasons: ["dependency", "owner_input", "merge_conflict", "remote_diverged"],
        notify: { onlyReasons: ["owner_input", "merge_conflict", "remote_diverged"] },
      },
      verifying: {
        to: ["awaiting_review", "done", "failed", "outcome_unknown", "running", "cancelled"],
        reasons: [],
        notify: N,
      },
      awaiting_review: {
        to: ["done", "running", "failed", "finalizing", "cancelled", "verifying"],
        reasons: [],
        notify: A,
      },
      finalizing: {
        to: ["awaiting_merge", "done", "blocked", "verifying", "failed", "outcome_unknown", "awaiting_review"],
        reasons: [],
        notify: N,
      },
      awaiting_merge: {
        to: ["finalizing", "failed", "running", "cancelled"],
        reasons: ["ci_failed"],
        notify: { onlyWhen: ["ci_green"], onlyReasons: ["ci_failed"] },
      },
      done: { to: [], reasons: [], notify: A },
      failed: { to: ["queued"], reasons: ["tests", "agent_exit", "agent_start", "pr_closed", "timeout"], notify: A },
      cancelled: { to: [], reasons: [], notify: N },
      outcome_unknown: {
        to: ["done", "failed", "queued", "awaiting_review"],
        reasons: ["lost_contact", "lane_host_lost", "verify_unclear", "archive_unconfirmed", "setup_unconfirmed"],
        notify: A,
      },
    },
  },
  step: {
    owner: "core",
    states: {
      running: { to: ["done", "failed"], reasons: [], notify: N },
      done: { to: [], reasons: [], notify: N },
      failed: { to: ["running", "fixed"], reasons: [], notify: N },
      fixed: { to: [], reasons: [], notify: N },
    },
  },
  approval: {
    owner: "core",
    states: {
      pending: { to: ["sending", "expired", "superseded"], reasons: [], notify: A },
      sending: {
        to: ["allowed_once", "allowed_for_task", "denied", "delivery_failed", "superseded"],
        reasons: [],
        notify: N,
      },
      allowed_once: { to: [], reasons: [], notify: N },
      allowed_for_task: { to: [], reasons: [], notify: N },
      denied: { to: [], reasons: [], notify: N },
      expired: { to: [], reasons: ["timeout"], notify: N },
      superseded: { to: [], reasons: ["newer", "task_ended", "cleared"], notify: N },
      delivery_failed: {
        to: ["sending", "allowed_once", "allowed_for_task", "denied", "superseded"],
        reasons: ["agent_disconnected"],
        notify: A,
      },
    },
  },
  question: {
    owner: "core",
    states: {
      pending: { to: ["sending", "superseded"], reasons: [], notify: A },
      sending: { to: ["answered", "delivery_failed", "superseded"], reasons: [], notify: N },
      answered: { to: [], reasons: [], notify: N },
      superseded: { to: [], reasons: ["task_ended", "cleared"], notify: N },
      delivery_failed: { to: ["sending", "answered", "superseded"], reasons: ["agent_disconnected"], notify: A },
    },
  },
  job: {
    owner: "core",
    states: {
      scheduled: { to: ["running", "paused"], reasons: [], notify: N },
      running: { to: ["delivered", "late", "failed", "needs_owner"], reasons: [], notify: N },
      delivered: { to: ["scheduled"], reasons: [], notify: A },
      late: { to: ["delivered", "failed"], reasons: ["asleep", "core_down"], notify: A },
      failed: { to: ["scheduled", "running"], reasons: ["source"], notify: A },
      paused: { to: ["scheduled"], reasons: [], notify: N },
      needs_owner: { to: ["running", "failed"], reasons: ["captcha"], notify: A },
    },
  },
  source: {
    owner: "core",
    states: {
      ready: { to: ["auth_expired", "unreachable"], reasons: [], notify: N },
      auth_expired: { to: ["ready"], reasons: [], notify: A },
      unreachable: { to: ["ready", "auth_expired"], reasons: [], notify: N },
    },
  },
  file: {
    owner: "core",
    states: {
      reading: { to: ["ready", "too_large", "unsupported", "missing"], reasons: [], notify: N },
      ready: { to: ["missing", "reading"], reasons: [], notify: N },
      too_large: { to: [], reasons: [], notify: N },
      unsupported: { to: [], reasons: [], notify: N },
      missing: { to: ["reading"], reasons: [], notify: N },
    },
  },
  credential: {
    owner: "core",
    states: {
      not_set: { to: ["checking"], reasons: [], notify: N },
      checking: { to: ["valid", "invalid", "keychain_denied"], reasons: [], notify: N },
      valid: { to: ["checking", "invalid"], reasons: [], notify: N },
      invalid: { to: ["checking"], reasons: [], notify: A },
      keychain_denied: { to: ["checking"], reasons: [], notify: N },
    },
  },
  agent: {
    owner: "core",
    states: {
      ready: { to: ["not_installed", "not_logged_in", "untested"], reasons: [], notify: N },
      not_installed: { to: ["ready", "not_logged_in", "untested"], reasons: [], notify: N },
      not_logged_in: { to: ["ready", "not_installed", "untested"], reasons: [], notify: N },
      untested: { to: ["ready", "not_installed", "not_logged_in"], reasons: [], notify: N },
    },
  },
  core: {
    owner: "shell",
    states: {
      connected: { to: ["reconnecting"], reasons: [], notify: N },
      reconnecting: { to: ["connected", "disconnected"], reasons: [], notify: N },
      disconnected: { to: ["reconnecting", "connected"], reasons: ["version_mismatch"], notify: N },
    },
  },
} as const satisfies Readonly<Record<string, EntitySpec>>;

type Table = typeof STATES;
export type EntityId = keyof Table;
export type StateOf<E extends EntityId> = keyof Table[E]["states"] & string;
type SpecOf<E extends EntityId, S extends StateOf<E>> = Table[E]["states"][S] extends StateSpec
  ? Table[E]["states"][S]
  : never;
export type ReasonOf<E extends EntityId, S extends StateOf<E>> = SpecOf<E, S>["reasons"][number];
/** `"task.finalizing"` */
export type StatusKey = { [E in EntityId]: `${E}.${StateOf<E>}` }[EntityId];
/** `"task.verifying->running"` */
export type TransitionKey = {
  [E in EntityId]: { [S in StateOf<E>]: `${E}.${S}->${SpecOf<E, S>["to"][number]}` }[StateOf<E>];
}[EntityId];

export const ENTITY_IDS: readonly EntityId[] = Object.keys(STATES).filter(isEntityId);

/** States of `entity`, or `[]` for an unknown entity id. */
export function statesOf(entity: string): readonly string[] {
  return isEntityId(entity) ? Object.keys(STATES[entity].states) : [];
}

/** Typed state ids of one entity, in table order. */
export function stateIds<E extends EntityId>(entity: E): readonly StateOf<E>[] {
  const states = STATES[entity].states;
  return Object.keys(states).filter((state): state is StateOf<E> => Object.hasOwn(states, state));
}

/** Every reason code of one entity, across its states. */
export type EntityReason<E extends EntityId> = { [S in StateOf<E>]: ReasonOf<E, S> }[StateOf<E>];

export function reasonIds<E extends EntityId>(entity: E): readonly EntityReason<E>[] {
  const all = new Set<string>();
  for (const state of statesOf(entity)) for (const reason of stateSpec(entity, state)?.reasons ?? []) all.add(reason);
  const isReason = (reason: string): reason is EntityReason<E> => all.has(reason);
  return [...all].filter(isReason);
}

export function isEntityId(value: string): value is EntityId {
  return Object.hasOwn(STATES, value);
}

/** The spec of one state, or undefined if the entity or state is not in the table. */
export function stateSpec(entity: string, state: string): StateSpec | undefined {
  if (!isEntityId(entity)) return undefined;
  const states: Readonly<Record<string, StateSpec>> = STATES[entity].states;
  return Object.hasOwn(states, state) ? states[state] : undefined;
}

/**
 * Task states whose entry increases the attempt's `controlVersion` (design.md D18). Not listed:
 * `running`, `waiting_approval`, `blocked`, `awaiting_review`, `awaiting_merge` — so resolving one
 * approval never invalidates a queued answer to another.
 */
export const CONTROL_STATES = [
  "cancelled",
  "queued",
  "verifying",
  "finalizing",
  "outcome_unknown",
  "done",
  "failed",
] as const satisfies readonly StateOf<"task">[];

/** Whether entering task state `state` increases the attempt's `controlVersion`. */
export function bumpsControlVersion(state: string): boolean {
  return CONTROL_STATES.some((control) => control === state);
}
