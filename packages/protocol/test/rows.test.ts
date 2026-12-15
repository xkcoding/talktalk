import { describe, expect, test } from "bun:test";

import {
  ATTENTION_KINDS,
  ATTENTION_STATES,
  NOTIFICATION_PERMISSIONS,
  ROW_ENTITIES,
  Row,
  decodeCommand,
  topicOfRow,
} from "../src/index.ts";
import { COMMAND_ARGS, REQUEST_KEY, ROWS, SHA, id, invalidFixtures, without } from "./support/fixtures.ts";

test("row entities", () => {
  expect(ROW_ENTITIES.toSorted()).toEqual(
    [
      "task",
      "approval",
      "question",
      "attention",
      "counter",
      "agent",
      "credential",
      "step",
      "evidence",
      "settings",
      "repo",
      "template",
    ].toSorted(),
  );
  expect(Object.keys(ROWS).toSorted()).toEqual(ROW_ENTITIES.toSorted());
});

describe("each row entity", () => {
  test.each(Object.entries(ROWS))("%s round-trips and rejects each missing required field", (_entity, row) => {
    const decoded: unknown = Row.decode(JSON.parse(JSON.stringify(row)));
    expect(decoded).toEqual({ ok: true, value: row });
    for (const [path, fixture] of invalidFixtures(Row.node, row)) {
      expect({ path, ok: Row.decode(fixture).ok }).toEqual({ path, ok: false });
    }
  });
});

describe("origin on every owner-facing item", () => {
  test.each([
    ["approval without attemptId", ROWS.approval, ["attemptId"]],
    ["approval without generation", ROWS.approval, ["generation"]],
    ["approval without requestKey", ROWS.approval, ["requestKey"]],
    ["agent question without requestKey", ROWS.question, ["requestKey"]],
    ["question without attemptId", ROWS.question, ["attemptId"]],
    ["approval item without requestKey", ROWS.attention, ["origin", "requestKey"]],
    ["approval item without attemptId", ROWS.attention, ["origin", "attemptId"]],
    ["question item without generation", { ...ROWS.attention, kind: "question" }, ["origin", "generation"]],
  ] as const)("%s is rejected", (_name, row, path) => {
    expect(Row.decode(without(row, path)).ok).toBe(false);
  });

  test("a tt ask question has no requestKey, and may not have one", () => {
    const ttAsk = { ...ROWS.question, requestKey: undefined, source: "tt_ask" };
    expect(Row.decode(ttAsk).ok).toBe(true);
    expect(Row.decode({ ...ttAsk, requestKey: REQUEST_KEY }).ok).toBe(false);
  });

  test("a credential item carries a credential origin", () => {
    const item = { ...ROWS.attention, kind: "credential", origin: { credentialId: id("cred") } };
    expect(Row.decode(item).ok).toBe(true);
    expect(Row.decode({ ...item, kind: "approval" }).ok).toBe(false);
  });
});

test("attention item kinds and states", () => {
  expect(ATTENTION_KINDS).toEqual([
    "approval",
    "question",
    "review",
    "merge",
    "unknown_outcome",
    "blocked",
    "credential",
    "source",
  ]);
  expect(ATTENTION_STATES).toEqual(["open", "answered", "superseded"]);
  expect(Row.decode({ ...ROWS.attention, state: "closed" }).ok).toBe(false);
});

test("settings carries read-only notificationPermission; settings.update may not set it", () => {
  expect(NOTIFICATION_PERMISSIONS).toEqual(["unknown", "authorized", "provisional", "denied", "not_determined"]);
  expect(Row.decode({ ...ROWS.settings, notificationPermission: "maybe" }).ok).toBe(false);
  const patch = { ...COMMAND_ARGS["settings.update"].patch, notificationPermission: "authorized" };
  expect(decodeCommand("settings.update", { patch })).toMatchObject({ ok: false, error: { code: "invalid_args" } });
});

test("proxy URLs carry no userinfo", () => {
  const proxy = { https: "http://user:pw@proxy.local:8080" };
  expect(Row.decode({ ...ROWS.settings, proxy }).ok).toBe(false);
});

test.each(["core", "attention_item", "bot"])("rows of entity %s from the core are rejected", (entity) => {
  expect(
    Row.decode({ entity, id: "x", version: 0, asOf: ROWS.task.asOf, state: "connected", since: ROWS.task.since }).ok,
  ).toBe(false);
});

test("a row with an unknown optional field is accepted and the field ignored", () => {
  const decoded: unknown = Row.decode({ ...ROWS.credential, rotatedAt: ROWS.task.since });
  expect(decoded).toEqual({ ok: true, value: ROWS.credential });
});

test.each([
  ["task", "tasks"],
  ["counter", "attention"],
  ["step", `steps:${id("task")}`],
  ["evidence", `evidence:${id("task")}`],
] as const)("%s rows belong to topic %s", (entity, topic) => {
  const decoded = Row.decode(ROWS[entity]);
  expect(decoded.ok && topicOfRow(decoded.value)).toBe(topic);
});

const changes = { ids: ["add-greeting"], commitSha: SHA, truncated: false };
test("repo rows distinguish unknown from committed changes", () => {
  for (const value of [ROWS.repo, { ...ROWS.repo, changes }]) {
    const decoded: unknown = Row.decode(value);
    expect(decoded).toEqual({ ok: true, value });
  }
});
test.each([
  ["ids[0]", { ...changes, ids: ["Bad_Id"] }],
  ["ids", { ...changes, ids: Array.from({ length: 257 }, (_, i) => String(i)) }],
  ["commitSha", { ...changes, commitSha: SHA.toUpperCase() }],
  ["truncated", { ids: [], commitSha: SHA }],
] as const)("repo rejects malformed changes.%s", (field, invalid) => {
  expect(Row.decode({ ...ROWS.repo, changes: invalid })).toMatchObject({ ok: false, path: `changes.${field}` });
});
