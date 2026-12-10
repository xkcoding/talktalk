import { describe, expect, test } from "bun:test";

import { ENTITY_IDS, s, stateRow, stateSpec, statesOf, type EntityId } from "../src/index.ts";

const AT = "2026-12-10T09:04:00.000Z";
const row = (entity: EntityId, state: string, extra: Record<string, unknown> = {}) => ({
  entity,
  id: "x1",
  version: 0,
  asOf: AT,
  state,
  since: AT,
  ...extra,
});

const cases = ENTITY_IDS.flatMap((entity) => statesOf(entity).map((state) => [entity, state] as const));
const otherReason = (entity: EntityId, state: string): string | undefined => {
  const own = stateSpec(entity, state)?.reasons ?? [];
  return statesOf(entity)
    .flatMap((other) => stateSpec(entity, other)?.reasons ?? [])
    .find((reason) => !own.includes(reason));
};

describe("INV-PROTOCOL-002 every state row has state, since, asOf, version and a registered reason", () => {
  test.each(cases)("%s.%s", (entity, state) => {
    const schema = stateRow(entity, s.string({ max: 8 }), {});
    expect(schema.decode(row(entity, state)).ok).toBe(true);
    for (const field of ["state", "since", "asOf", "version"]) {
      const without = Object.fromEntries(Object.entries(row(entity, state)).filter(([key]) => key !== field));
      expect({ field, ok: schema.decode(without).ok }).toEqual({ field, ok: false });
    }
    const registered = stateSpec(entity, state)?.reasons ?? [];
    for (const reason of registered) expect(schema.decode(row(entity, state, { reason })).ok).toBe(true);
    const foreign = otherReason(entity, state);
    if (foreign !== undefined) expect(schema.decode(row(entity, state, { reason: foreign })).ok).toBe(false);
    expect(schema.decode(row(entity, state, { reason: "not_a_reason" })).ok).toBe(false);
  });
});

test.each([
  ["task row without since", "task", row("task", "running", { since: undefined })],
  ["approval superseded with reason timeout", "approval", row("approval", "superseded", { reason: "timeout" })],
  ["task running with a reason", "task", row("task", "running", { reason: "owner_input" })],
  ["state outside the table", "agent", row("agent", "degraded")],
  ["entity mismatch", "task", row("approval", "pending")],
] as const)("rejects %s", (_name, entity, input) => {
  expect(stateRow(entity, s.string({ max: 8 }), {}).decode(input).ok).toBe(false);
});

test("entity-specific fields are added to the base", () => {
  const schema = stateRow("step", s.string({ max: 8 }), { ordinal: s.int({ min: 0 }) });
  expect(schema.decode(row("step", "running", { ordinal: 2 }))).toMatchObject({ ok: true, value: { ordinal: 2 } });
  expect(schema.decode(row("step", "running")).ok).toBe(false);
});
