import { describe, expect, test } from "bun:test";

import { COMMANDS, COMMAND_NAMES, answerAllowed, decodeCommand, isCommandName, offersFor } from "../src/index.ts";
import { COMMAND_ARGS, SHA, id, invalidFixtures } from "./support/fixtures.ts";

test("the Slice 1 catalogue is exactly 25 names", () => {
  const names: readonly string[] = COMMAND_NAMES;
  expect(names.toSorted()).toEqual(
    [
      "task.dispatch",
      "task.cancel",
      "task.retry",
      "task.sendBack",
      "task.accept",
      "task.discard",
      "task.resolveUnknown",
      "task.openLane",
      "task.openPr",
      "task.refreshMerge",
      "attention.answer",
      "approval.resend",
      "question.resend",
      "agent.configure",
      "agent.recheck",
      "agent.optIn",
      "credential.set",
      "credential.check",
      "credential.remove",
      "settings.update",
      "repo.add",
      "repo.remove",
      "repo.confirmChecks",
      "template.save",
      "template.remove",
    ].toSorted(),
  );
  expect(Object.keys(COMMAND_ARGS).toSorted()).toEqual(names.toSorted());
});

describe("each command", () => {
  test.each(Object.entries(COMMAND_ARGS))(
    "%s: valid fixture decodes; each missing argument is invalid_args",
    (name, args) => {
      const decoded: unknown = decodeCommand(name, args);
      expect(decoded).toEqual({ ok: true, command: { name, args } });
      if (!isCommandName(name)) throw new Error(`fixture for unknown command ${name}`);
      const invalid = invalidFixtures(COMMANDS[name].args.node, args);
      for (const [path, fixture] of invalid) {
        const result = decodeCommand(name, fixture);
        expect({ path, code: result.ok ? "ok" : result.error.code }).toEqual({ path, code: "invalid_args" });
      }
    },
  );
});

test("unknown command names, including merge", () => {
  for (const name of ["task.merge", "review.submit", "memory.add", ""]) {
    expect(decodeCommand(name, {})).toMatchObject({ ok: false, error: { code: "unknown_command" } });
  }
});

test("wrong id prefix names the field", () => {
  const result = decodeCommand("task.cancel", { taskId: id("lane") });
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_args", details: { field: "taskId" } } });
});

test.each(["review", "propose"])("dispatch kind %s is kind_not_available in Slice 1", (kind) => {
  const result = decodeCommand("task.dispatch", { ...COMMAND_ARGS["task.dispatch"], kind });
  expect(result).toMatchObject({
    ok: false,
    error: { code: "invalid_args", details: { reason: "kind_not_available" } },
  });
});

test.each([
  ["change without changeId", { repoId: id("repo"), kind: "change", instanceId: id("agent") }],
  ["free without prompt", { repoId: id("repo"), kind: "free", instanceId: id("agent") }],
  ["free with changeId", { repoId: id("repo"), kind: "free", prompt: "x", changeId: "c", instanceId: id("agent") }],
])("dispatch %s is invalid", (_name, args) => {
  expect(decodeCommand("task.dispatch", args).ok).toBe(false);
});

test.each([
  ["decision", { decision: "deny" }, true],
  ["option", { optionId: "main" }, true],
  ["text", { text: "use main" }, true],
  ["two kinds at once", { decision: "deny", text: "x" }, false],
  ["unknown decision", { decision: "maybe" }, false],
] as const)("attention.answer %s", (_name, answer, ok) => {
  expect(decodeCommand("attention.answer", { attentionId: id("attention"), answer }).ok).toBe(ok);
});

test("tier 3 allow_for_task is not permitted by the shared check", () => {
  const offers = offersFor(["external", "credential"]);
  expect(answerAllowed(offers, "allow_for_task")).toBe(false);
  expect(answerAllowed(offers, "allow_once")).toBe(true);
  expect(answerAllowed(offersFor(["external"]), "allow_for_task")).toBe(true);
});

test("string and path bounds", () => {
  const accept = { taskId: id("task"), candidateSha: SHA.toUpperCase(), confirmedItemIds: [] };
  expect(decodeCommand("task.accept", accept).ok).toBe(false);
  expect(decodeCommand("repo.add", { path: "relative/repo" }).ok).toBe(false);
  expect(decodeCommand("repo.add", { path: `/${"é".repeat(512)}` }).ok).toBe(false);
  expect(decodeCommand("task.sendBack", { taskId: id("task"), note: "x".repeat(4001) }).ok).toBe(false);
  const budget = { maxTurns: 1, maxFixRounds: 3, wallClockMs: 1 };
  const template = { ...COMMAND_ARGS["template.save"].template, budget };
  expect(decodeCommand("template.save", { template }).ok).toBe(false);
});

test("credential.set's result value is a ref only", () => {
  const value = COMMANDS["credential.set"].value;
  expect(value.decode({ credentialId: id("cred") }).ok).toBe(true);
  expect(value.node.kind === "object" ? Object.keys(value.node.fields) : []).toEqual(["credentialId"]);
});

test("template.save accepts only tier 3 and at most 64 credential ids", () => {
  const name = "template.save";
  const args = { ...COMMAND_ARGS[name], credentialConfirmation: { tier: 3, credentialIds: [id("cred")] } };
  const decoded: unknown = decodeCommand(name, args);
  expect(decoded).toEqual({ ok: true, command: { name, args } });
  for (const [confirmation, field] of [
    [{ tier: 2, credentialIds: [] }, "tier"],
    [{ tier: 3, credentialIds: [id("repo")] }, "credentialIds[0]"],
    [{ tier: 3, credentialIds: Array(65).fill(id("cred")) }, "credentialIds"],
  ] as const) {
    expect(decodeCommand(name, { ...args, credentialConfirmation: confirmation })).toMatchObject({
      ok: false,
      error: { code: "invalid_args", details: { field: `credentialConfirmation.${field}` } },
    });
  }
});
