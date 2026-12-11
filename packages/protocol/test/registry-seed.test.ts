// The registry seed (design.md D9; spec "Invariant registry entries"). Ids are listed as
// "<AREA> <numbers>" so this file does not count as a test of the seeded invariants.
import { describe, expect, test } from "bun:test";

import registry from "../invariants.json" with { type: "json" };

const ids = (area: string, numbers: readonly number[]) =>
  numbers.map((n) => ["INV", area, String(n).padStart(3, "0")].join("-"));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Owner change -> ids it owns, per overview §10.1, §10.2 and the Slice 1 change specs. */
const SEED: Record<string, readonly string[]> = {
  "core-store-outbox": [...ids("STORE", [1, 5, 6, 7, ...range(8, 11)]), ...ids("OUTBOX", [1, 2, 3, 4, ...range(5, 7)])],
  "agent-adapter-contract": [...ids("CONTRACT", [1, 2]), ...ids("FAKEAGENT", [1, 2])],
  "credentials-keychain": ids("CRED", [1, 2, 3, 4]),
  "shell-foundation": ids("SHELL", range(1, 5)),
  "core-transport": [...ids("TRANSPORT", [1, 2, 3]), ...ids("PROTOCOL", [4])],
  "core-daemon-lifecycle": ids("DAEMON", range(1, 5)),
  "lane-host-sandbox": [...ids("DISPATCH", [7, 9]), ...ids("SEC", [1]), ...ids("LANE", range(1, 4))],
  "adapter-codex": ids("ADAPTER", range(1, 5)),
  "authz-mandates": ids("AUTHZ", [1, 2, 3, 4, 7, 8, 9, 10, 11]),
  "attention-notifications": [...ids("ATTN", range(1, 4)), ...ids("NOTIFY", range(1, 6))],
  "shell-lanes-approvals": ids("SURFACE", range(1, 6)),
  "u1-dispatch-lanes": ids("DISPATCH", [1, 2, 3, 4, 5, 6, 8, ...range(10, 14)]),
  "notify-when-shell-closed": ids("CLOSED", range(1, 3)),
  "u1-verify-finalize": [...ids("VERIFY", range(1, 4)), ...ids("FINAL", range(1, 4))],
  "u2-decision-relay": ids("APPROVAL", range(1, 6)),
  "slice1-closed-loop-e2e": ids("SLICE1", range(1, 5)),
  "protocol-states-and-wire": ids("PROTOCOL", [1, 2, 3, 5, 6, 7]),
  "core-store-extensions": [...ids("STORE", [12]), ...ids("PROTOCOL", [8])],
};

const CORE_10_1: Record<string, readonly string[]> = {
  "core-store-outbox": [...ids("STORE", [1]), ...ids("OUTBOX", [2, 3, 4])],
  "u1-dispatch-lanes": ids("DISPATCH", [1, 2, 3, 5, 6]),
  "lane-host-sandbox": [...ids("DISPATCH", [7]), ...ids("SEC", [1])],
  "u2-decision-relay": ids("APPROVAL", [1, 2]),
  "authz-mandates": ids("AUTHZ", [1, 2, 3]),
  "u1-verify-finalize": [...ids("VERIFY", [1]), ...ids("FINAL", [1])],
  "credentials-keychain": ids("CRED", [1]),
};

const owners = new Map(registry.invariants.map((entry) => [entry.id, entry.owner]));

test("the seed has exactly the 116 expected ids, all Slice 1", () => {
  const expected = Object.values(SEED).flat();
  expect(expected).toHaveLength(116);
  expect(registry.invariants.map((entry) => entry.id).toSorted()).toEqual(expected.toSorted());
  expect(new Set(registry.invariants.map((entry) => entry.slice))).toEqual(new Set([1]));
});

describe("each id has its owner change", () => {
  test.each(Object.entries(SEED))("%s", (owner, owned) => {
    expect(owned.map((id) => [id, owners.get(id)])).toEqual(owned.map((id) => [id, owner]));
  });
});

test("the 19 core invariants of overview §10.1 are present with their owners", () => {
  const core = Object.entries(CORE_10_1).flatMap(([owner, owned]) => owned.map((id) => [id, owner]));
  expect(core).toHaveLength(19);
  for (const [id, owner] of core) expect([id, owners.get(id ?? "")]).toEqual([id, owner]);
});
