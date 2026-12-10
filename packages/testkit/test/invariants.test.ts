import { expect, test } from "bun:test";

import { checkInvariantRegistry, collectInvariantRefs } from "../src/index.ts";

const refs = collectInvariantRefs(
  new Map([
    ["a.test.ts", 'test("INV-DISPATCH-001: an unknown outcome never authorizes a resend", () => {});'],
    ["b.test.ts", 'test("INV-LANE-002 keeps order", () => {});'],
  ]),
);
const registered = (...ids: string[]) => ids.map((id) => ({ id, statement: "s" }));

test.each([
  ["all invariants tested", registered("INV-DISPATCH-001", "INV-LANE-002"), []],
  [
    "registered but untested",
    registered("INV-DISPATCH-001", "INV-LANE-002", "INV-LANE-003"),
    [{ kind: "untested", id: "INV-LANE-003" }],
  ],
  [
    "tested but unregistered",
    registered("INV-DISPATCH-001"),
    [{ kind: "unregistered", id: "INV-LANE-002", file: "b.test.ts" }],
  ],
  [
    "malformed and duplicate ids",
    registered("INV-DISPATCH-001", "INV-DISPATCH-001", "INV-LANE-002", "inv-x-1"),
    [
      { kind: "duplicate-id", id: "INV-DISPATCH-001" },
      { kind: "malformed-id", id: "inv-x-1" },
      { kind: "untested", id: "inv-x-1" },
    ],
  ],
] as const)("%s", (_name, invariants, expected) => {
  expect(checkInvariantRegistry(invariants, refs)).toEqual([...expected]);
});
