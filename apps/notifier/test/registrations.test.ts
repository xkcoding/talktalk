import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { registrations } from "../registrations.ts";

// The 2026-12-14 dump reduced to the helper's three fields, with the worktree prefix replaced.
const captured = readFileSync(path.join(import.meta.dir, "fixtures/lsregister.txt"), "utf8");
const stale = "/Example Worktree/target/notifier/Notifier.app";
const nested = "/Example Worktree/talktalk.app/Contents/Helpers/Notifier.app";
const current = captured.replace(stale, nested);

test("flag the captured stale registration even when the bundle on disk is correct", () => {
  const check = Bun.spawnSync([process.execPath, path.join(import.meta.dir, "../registrations.ts")], {
    stdin: Buffer.from(captured),
    env: process.env,
  });
  expect(check.stdout.toString()).toContain("MISSING UNEXPECTED " + stale);
  expect(check.exitCode).toBe(1);
});

test("list every helper, ignoring the shell even when a path contains spaces", async () => {
  const shell = captured.replace(".shell.notifier", ".shell").replace(stale, "/Example Worktree/talktalk.app");
  const lines = [shell, captured, current].join("\n-----\n").split("\n");
  const result = await registrations(lines, nested, () => true);
  expect(result.ok).toBe(false);
  expect(result.report.slice(0, -1)).toEqual(["UNEXPECTED " + stale, "OK " + nested]);
});

test("require exactly one existing nested helper", async () => {
  const lines = current.split("\n");
  expect(await registrations(lines, nested, () => true)).toEqual({ ok: true, report: ["OK " + nested] });
  expect((await registrations(lines, nested, () => false)).report[0]).toBe("MISSING " + nested);
  expect((await registrations([...lines, ...lines], nested, () => true)).ok).toBe(false);
  expect((await registrations([], nested, () => true)).ok).toBe(false);
});
