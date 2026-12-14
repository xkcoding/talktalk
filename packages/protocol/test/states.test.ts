import { describe, expect, test } from "bun:test";

import {
  CONTROL_STATES,
  ENTITY_IDS,
  RISK_IDS,
  RISKS,
  STATES,
  stateSpec,
  statesOf,
  type EntityId,
} from "../src/index.ts";

const targets = (entity: EntityId, state: string): readonly string[] => stateSpec(entity, state)?.to ?? [];
const reasons = (entity: EntityId, state: string): readonly string[] => stateSpec(entity, state)?.reasons ?? [];

test("entity list and owners", () => {
  expect(new Set(ENTITY_IDS)).toEqual(
    new Set([
      "bot",
      "conversation",
      "task",
      "step",
      "approval",
      "question",
      "job",
      "source",
      "file",
      "credential",
      "agent",
      "core",
    ]),
  );
  expect(ENTITY_IDS.filter((entity) => STATES[entity].owner === "shell")).toEqual(["core"]);
});

const TRANSITIONS: readonly [EntityId, string, readonly string[]][] = [
  ["task", "queued", ["running", "cancelled", "failed", "outcome_unknown"]],
  ["task", "running", ["waiting_approval", "blocked", "verifying", "failed", "cancelled", "outcome_unknown"]],
  ["task", "waiting_approval", ["running", "failed", "cancelled", "outcome_unknown"]],
  ["task", "blocked", ["running", "failed", "cancelled", "outcome_unknown"]],
  ["task", "verifying", ["awaiting_review", "done", "failed", "outcome_unknown", "running", "cancelled"]],
  ["task", "awaiting_review", ["done", "running", "failed", "finalizing", "cancelled", "verifying"]],
  [
    "task",
    "finalizing",
    ["awaiting_merge", "done", "blocked", "verifying", "failed", "outcome_unknown", "awaiting_review"],
  ],
  ["task", "awaiting_merge", ["finalizing", "failed", "running", "cancelled"]],
  ["task", "failed", ["queued"]],
  ["task", "outcome_unknown", ["done", "failed", "queued", "awaiting_review"]],
  ["task", "done", []],
  ["task", "cancelled", []],
  ["approval", "pending", ["sending", "expired", "superseded"]],
  ["approval", "sending", ["allowed_once", "allowed_for_task", "denied", "delivery_failed", "superseded"]],
  ["approval", "delivery_failed", ["sending", "allowed_once", "allowed_for_task", "denied", "superseded"]],
  ["approval", "allowed_once", []],
  ["approval", "allowed_for_task", []],
  ["approval", "denied", []],
  ["approval", "expired", []],
  ["approval", "superseded", []],
  ["question", "pending", ["sending", "superseded"]],
  ["question", "sending", ["answered", "delivery_failed", "superseded"]],
  ["question", "delivery_failed", ["sending", "answered", "superseded"]],
  ["question", "answered", []],
  ["question", "superseded", []],
  ["agent", "ready", ["not_installed", "not_logged_in", "untested"]],
  ["agent", "not_installed", ["ready", "not_logged_in", "untested"]],
  ["agent", "not_logged_in", ["ready", "not_installed", "untested"]],
  ["agent", "untested", ["ready", "not_installed", "not_logged_in"]],
  ["step", "running", ["done", "failed"]],
  ["step", "failed", ["running", "fixed"]],
  ["step", "done", []],
  ["step", "fixed", []],
  ["credential", "not_set", ["checking"]],
  ["credential", "checking", ["valid", "invalid", "keychain_denied"]],
  ["credential", "valid", ["checking", "invalid"]],
  ["credential", "invalid", ["checking"]],
  ["credential", "keychain_denied", ["checking"]],
  ["core", "connected", ["reconnecting"]],
  ["core", "reconnecting", ["connected", "disconnected"]],
  ["core", "disconnected", ["reconnecting", "connected"]],
];

describe("transition lists", () => {
  test.each(TRANSITIONS)("%s.%s", (entity, state, expected) => {
    expect(new Set(targets(entity, state))).toEqual(new Set(expected));
  });

  test("every state of the Slice 1 entities is covered by the table above", () => {
    for (const entity of ["task", "approval", "question", "agent", "step", "credential", "core"] as const) {
      const listed = TRANSITIONS.filter(([e]) => e === entity).map(([, state]) => state);
      expect(new Set(listed)).toEqual(new Set(statesOf(entity)));
    }
  });
});

const REASONS: readonly [EntityId, string, readonly string[]][] = [
  ["task", "blocked", ["dependency", "owner_input", "merge_conflict", "remote_diverged"]],
  ["task", "failed", ["tests", "agent_exit", "agent_start", "pr_closed", "timeout"]],
  ["task", "awaiting_merge", ["ci_failed"]],
  [
    "task",
    "outcome_unknown",
    ["lost_contact", "lane_host_lost", "verify_unclear", "archive_unconfirmed", "setup_unconfirmed"],
  ],
  ["approval", "expired", ["timeout"]],
  ["approval", "superseded", ["newer", "task_ended", "cleared"]],
  ["approval", "delivery_failed", ["agent_disconnected"]],
  ["question", "superseded", ["task_ended", "cleared"]],
  ["question", "delivery_failed", ["agent_disconnected"]],
  ["core", "disconnected", ["version_mismatch"]],
  ["job", "late", ["asleep", "core_down"]],
];

describe("reason lists", () => {
  test.each(REASONS)("%s.%s", (entity, state, expected) => {
    expect(new Set(reasons(entity, state))).toEqual(new Set(expected));
  });

  test("every other state of task, approval, question, agent, step, credential, core has no reason", () => {
    for (const entity of ["task", "approval", "question", "agent", "step", "credential", "core"] as const) {
      for (const state of statesOf(entity)) {
        if (REASONS.some(([e, s]) => e === entity && s === state)) continue;
        expect(reasons(entity, state)).toEqual([]);
      }
    }
  });

  test("agent has no degraded state", () => {
    expect(statesOf("agent")).not.toContain("degraded");
  });
});

test("risk ids and tiers", () => {
  expect(RISK_IDS).toEqual(["scope", "external", "irreversible", "credential", "trust_config"]);
  expect(RISK_IDS.map((risk) => RISKS[risk].tier)).toEqual([1, 2, 3, 3, 3]);
});

test("control states are task states", () => {
  for (const state of CONTROL_STATES) expect(statesOf("task")).toContain(state);
});
