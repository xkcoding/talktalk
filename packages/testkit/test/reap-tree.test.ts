// The detached delete itself: a violations.log that became non-empty after the tree was validated
// (a surviving writer) stops the delete, and the evidence and the root's marker stay.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { deleteTree } from "../src/isolation/reap-tree.ts";

test("a delete stops at a non-empty violations.log and keeps it with the root's marker", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "talktalk-test-")));
  try {
    const log = path.join(root, "home", "tmp", "violations.log");
    mkdirSync(path.dirname(log), { recursive: true });
    writeFileSync(path.join(root, "owner.json"), "{}");
    writeFileSync(log, "agent-cli\tlate\n");

    expect(() => deleteTree(root)).toThrow("violations");

    expect([readFileSync(log, "utf8"), existsSync(path.join(root, "owner.json"))]).toEqual(["agent-cli\tlate\n", true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
