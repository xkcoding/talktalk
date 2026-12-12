import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { COMMAND_NAMES, COMMANDS } from "@talktalk/protocol";

const FORBIDDEN_COMMAND_PATTERNS: readonly RegExp[] = [
  /(?:^|\.)merge(?:Pr|PullRequest)?$/i,
  /(?:^|\.)close(?:Pr|PullRequest)?$/i,
  /(?:^|\.)approve(?:Pr|PullRequest)?$/i,
  /^pr\.(?:merge|close|approve)$/i,
  /^task\.(?:merge|close|approve)$/i,
];

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("INV-SURFACE-004: no merge, close, or approve command exists", () => {
  test("INV-SURFACE-004: compiled protocol command table contains no merge, close, or approve command", () => {
    const keys = Object.keys(COMMANDS);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys).toEqual([...COMMAND_NAMES]);

    for (const name of COMMAND_NAMES) {
      for (const pattern of FORBIDDEN_COMMAND_PATTERNS) {
        expect(pattern.test(name)).toBe(false);
      }
    }
  });

  test("INV-SURFACE-004: shell source issues no merge, close, or approve command", () => {
    const shellSrcRoot = resolve(import.meta.dir, "../src");
    const files = walkTsFiles(shellSrcRoot);
    expect(files.length).toBeGreaterThan(0);

    const issueCall = /\.issue\(\s*["']([^"']+)["']/g;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(issueCall)) {
        const commandName = match[1] ?? "";
        for (const pattern of FORBIDDEN_COMMAND_PATTERNS) {
          expect(pattern.test(commandName)).toBe(false);
        }
      }
    }
  });
});
