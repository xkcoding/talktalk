// Each rule of the invariant meta-test on an in-memory registry and a temp openspec/changes tree.
// Ids are assembled at run time so this file names no invariant itself.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { checkInvariantRegistry, collectInvariantRefs } from "@talktalk/testkit";

import { checkRegistry as check, readChanges, requiredSlice, type Changes } from "./support/registry.ts";

const checkRegistry = (
  entries: readonly unknown[],
  files: ReadonlyMap<string, string>,
  changes: Changes,
  slice?: number,
) => check(entries, files, { checkInvariantRegistry, collectInvariantRefs }, changes, slice);

const inv = (area: string, n: number) => ["INV", area, String(n).padStart(3, "0")].join("-");
const OUTBOX_3 = inv("OUTBOX", 3);
const entry = (overrides: Record<string, unknown> = {}) => ({
  id: OUTBOX_3,
  statement: "At most one worker holds a claim.",
  layer: "property",
  owner: "core-store-outbox",
  slice: 1,
  ...overrides,
});
const ACTIVE: Changes = { active: new Set(["core-store-outbox", "protocol-states-and-wire"]), archived: new Set() };
const ARCHIVED: Changes = { active: new Set(), archived: new Set(["core-store-outbox"]) };
const tested = new Map([["a.test.ts", `test("${OUTBOX_3} claims", () => {})`]]);
const none = new Map<string, string>();

test("pending: untested with an active owner passes and is reported", () => {
  expect(checkRegistry([entry()], none, ACTIVE)).toEqual({
    problems: [],
    pending: [`pending: ${OUTBOX_3} (core-store-outbox)`],
  });
});

test("archived owner without a test fails as untested", () => {
  expect(checkRegistry([entry()], none, ARCHIVED).problems).toEqual([`untested: ${OUTBOX_3}`]);
  expect(checkRegistry([entry()], tested, ARCHIVED)).toEqual({ problems: [], pending: [] });
});

test("unknown owner fails", () => {
  const report = checkRegistry([entry({ owner: "no-such-change" })], tested, ACTIVE);
  expect(report.problems).toEqual([`unknown-owner: ${OUTBOX_3} (no-such-change)`]);
});

test("strict slice mode requires a test for every entry of that slice, pending or not", () => {
  const entries = [entry(), entry({ id: inv("LATER", 1), slice: 2 })];
  expect(checkRegistry(entries, none, ACTIVE, 1).problems).toEqual([`untested: ${OUTBOX_3}`]);
  expect(checkRegistry(entries, tested, ACTIVE, 1).problems).toEqual([]);
  expect(checkRegistry(entries, tested, ACTIVE, 2).problems).toEqual([`untested: ${inv("LATER", 1)}`]);
});

describe("field validation", () => {
  test.each([
    ["statement", { statement: " " }],
    ["layer", { layer: "smoke" }],
    ["owner", { owner: "Not A Change" }],
    ["slice", { slice: 5 }],
    ["slice", { slice: "1" }],
  ])("invalid %s", (field, overrides) => {
    expect(checkRegistry([entry(overrides)], tested, ACTIVE).problems).toEqual([`invalid-field: ${OUTBOX_3}.${field}`]);
  });

  test("a non-object entry", () => {
    expect(checkRegistry([7], none, ACTIVE).problems).toContain("invalid-field: [0]");
  });
});

test("id format, duplicates and unregistered references (testkit rules)", () => {
  const multi = ["INV", "AGENT", "CONTRACT", "001"].join("-");
  expect(checkRegistry([entry({ id: multi })], none, ACTIVE).problems).toContain(`malformed-id: ${multi}`);
  expect(checkRegistry([entry(), entry()], tested, ACTIVE).problems).toEqual([`duplicate-id: ${OUTBOX_3}`]);
  const stray = new Map([["b.test.ts", `test("${inv("NOPE", 1)}", () => {})`]]);
  expect(checkRegistry([], stray, ACTIVE).problems).toEqual([`unregistered: ${inv("NOPE", 1)} (b.test.ts)`]);
  const namedMulti = new Map([["c.test.ts", `test("${multi} x", () => {})`]]);
  expect(checkRegistry([], namedMulti, ACTIVE).problems).toEqual([`malformed-id: ${multi}`]);
});

test("owner resolution reads active and archived changes from openspec/changes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "registry-"));
  mkdirSync(path.join(root, "openspec", "changes", "core-store-outbox"), { recursive: true });
  mkdirSync(path.join(root, "openspec", "changes", "archive", "2026-12-24-u2-decision-relay"), { recursive: true });
  mkdirSync(path.join(root, "openspec", "changes", "archive", "not-dated"), { recursive: true });
  const changes = readChanges(root);
  expect([...changes.active]).toEqual(["core-store-outbox"]);
  expect([...changes.archived]).toEqual(["u2-decision-relay"]);
  const relay = entry({ owner: "u2-decision-relay" });
  expect(checkRegistry([relay], none, changes).problems).toEqual([`untested: ${OUTBOX_3}`]);
  expect(readChanges(path.join(root, "missing"))).toEqual({ active: new Set(), archived: new Set() });
});

test.each([
  [undefined, undefined],
  ["", undefined],
  ["1", 1],
])("TT_INVARIANTS_REQUIRE_SLICE=%p -> %p", (value, slice) => {
  expect(requiredSlice(value)).toBe(slice);
});

test("an invalid TT_INVARIANTS_REQUIRE_SLICE is an error", () => {
  expect(() => requiredSlice("one")).toThrow();
});
