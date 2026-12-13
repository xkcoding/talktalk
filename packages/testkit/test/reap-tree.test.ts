// The detached delete itself: evidence and live nested roots stop it (names compared the way a
// case-insensitive APFS volume resolves them), and whatever it leaves behind stays marked.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { deleteTree } from "../src/isolation/reap-tree.ts";

/** Runs `body` on a fresh marked root, removed afterwards. */
const inRoot = (body: (root: string) => void) => (): void => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "talktalk-test-")));
  try {
    writeFileSync(path.join(root, "owner.json"), "{}");
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const write = (file: string, data: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
};

test.each([
  ["a non-empty violations.log", path.join("home", "tmp", "violations.log"), "agent-cli\tlate\n"],
  ["a case-renamed violations.log", path.join("home", "Violations.log"), "agent-cli\tlate\n"],
  ["a case-renamed nested root with a live owner", path.join("home", "TalkTalk-Test-live01", "owner.json"), "live"],
])("a delete stops at %s and keeps it with the root's marker", (_, kept, data) =>
  inRoot((root) => {
    const owner = JSON.stringify({ pid: process.pid, start: null });
    write(path.join(root, kept), data === "live" ? owner : data);

    expect(() => deleteTree(root)).toThrow();

    expect([existsSync(path.join(root, kept)), existsSync(path.join(root, "owner.json"))]).toEqual([true, true]);
  })(),
);

test(
  "a directory named owner.json inside the tree is deleted like any other directory",
  inRoot((root) => {
    write(path.join(root, "home", "owner.json", "data"), "");

    expect(() => deleteTree(root)).not.toThrow();

    expect(existsSync(root)).toBe(false);
  }),
);

test(
  "an entry added while the delete runs keeps the root and its marker",
  inRoot((root) => {
    write(path.join(root, "home", "file"), "");
    let added = false;
    const addOnce = (): void => {
      if (!added) writeFileSync(path.join(root, "late"), "");
      added = true;
    };

    expect(() => deleteTree(root, addOnce)).toThrow();

    expect(readdirSync(root).toSorted()).toEqual(["late", "owner.json"]);
  }),
);
