import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { laneEnv } from "../testing/worktree.ts";
import { nodeFs } from "./fs.ts";
import { normalize } from "./normalize.ts";

/** A real worktree in the isolated temp dir: `src/a.ts`, `bin/tool`, and `link` → a dir outside. */
function tree() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "authz-norm-")));
  const worktree = path.join(root, "wt");
  const outside = path.join(root, "outside");
  for (const dir of [path.join(worktree, "src"), path.join(worktree, "bin"), outside])
    mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(worktree, "src/a.ts"), "export {};\n");
  writeFileSync(path.join(worktree, "bin/tool"), "#!/bin/sh\necho hi\n");
  symlinkSync(outside, path.join(worktree, "link"));
  return { worktree, outside, ctx: { worktree, fs: nodeFs, env: laneEnv(root), home: path.join(root, "home") } };
}

describe("command strings and argv", () => {
  test.each([
    { command: "git -C . status --short", argv: ["git", "-C", ".", "status", "--short"] },
    { command: `git commit -m "fix: a \\"b\\""`, argv: ["git", "commit", "-m", 'fix: a "b"'] },
    { command: String.raw`echo 'a b' c\ d ""`, argv: ["echo", "a b", "c d", ""] },
    { command: ["git", "diff", "--stat"], argv: ["git", "diff", "--stat"] },
    { command: ["bash", "-c", "git status"], argv: ["git", "status"] },
    { command: ["bash", "-lc", "git status"], argv: ["bash", "-lc", "git status"] },
    { command: "ls src | wc -l", argv: ["sh", "-c", "ls src | wc -l"] },
    { command: "FOO=1 make", argv: ["sh", "-c", "FOO=1 make"] },
    { command: ["bash", "-lc", "cd x && make"], argv: ["bash", "-lc", "cd x && make"] },
  ])("$command → $argv", ({ command, argv }) => {
    const { worktree, ctx } = tree();
    const result = normalize({ type: "command", command, cwd: worktree }, ctx);
    expect(result).toMatchObject({ ok: true, action: { kind: "exec", argv, cwd: worktree } });
  });

  test.each([
    { command: `echo "unterminated`, code: "unterminated_quote" },
    { command: "echo trailing\\", code: "unterminated_quote" },
    { command: "echo $(whoami)", code: "command_substitution" },
    { command: "echo `whoami`", code: "command_substitution" },
    { command: "   ", code: "empty_command" },
  ])("INV-AUTHZ-004: $command is a classification error ($code)", ({ command, code }) => {
    const { worktree, ctx } = tree();
    expect(normalize({ type: "command", command, cwd: worktree }, ctx)).toMatchObject({ ok: false, error: { code } });
  });

  test("a compound command falls back to sh -c, an interpreter", () => {
    const { worktree, ctx } = tree();
    const result = normalize({ type: "command", command: "ls; rm -rf x", cwd: worktree }, ctx);
    expect(result).toMatchObject({ ok: true, action: { interpreter: true, contentDigest: null } });
  });

  test("a program inside the worktree is an interpreter; a system program is not", () => {
    const { worktree, ctx } = tree();
    const local = normalize({ type: "command", command: "./bin/tool --flag", cwd: worktree }, ctx);
    const system = normalize({ type: "command", command: "/bin/ls src", cwd: worktree }, ctx);
    expect(local).toMatchObject({ ok: true, action: { interpreter: true } });
    expect(system).toMatchObject({ ok: true, action: { interpreter: false } });
  });
});

describe("canonical paths", () => {
  test("a file change through a symlink resolves to the outside path", () => {
    const { worktree, outside, ctx } = tree();
    const result = normalize({ type: "file_change", cwd: worktree, changes: [{ path: "link/x", kind: "add" }] }, ctx);
    expect(result).toMatchObject({
      ok: true,
      action: { kind: "create", paths: [path.join(worktree, "link/x"), path.join(outside, "x")] },
    });
  });

  test("a `..` escape resolves to the outside path, including after a symlink", () => {
    const { worktree, outside, ctx } = tree();
    const dotdot = normalize(
      { type: "file_change", cwd: worktree, changes: [{ path: "src/../../outside/y", kind: "update" }] },
      ctx,
    );
    const viaLink = normalize({ type: "command", command: "cat link/../secret", cwd: worktree }, ctx);
    expect(dotdot).toMatchObject({ ok: true, action: { kind: "write", paths: [path.join(outside, "y")] } });
    expect(viaLink).toMatchObject({
      ok: true,
      action: { paths: [path.join(worktree, "secret"), path.join(path.dirname(outside), "secret")] },
    });
  });

  test("mixed changes take the most severe kind and list every path", () => {
    const { worktree, ctx } = tree();
    const changes = [
      { path: "src/a.ts", kind: "update" },
      { path: "src/b.ts", kind: "delete" },
    ];
    const result = normalize({ type: "file_change", cwd: worktree, changes }, ctx);
    expect(result).toMatchObject({
      ok: true,
      action: { kind: "delete", paths: [path.join(worktree, "src/a.ts"), path.join(worktree, "src/b.ts")] },
    });
  });
});

describe("request kinds", () => {
  test("a network approval context is a network action, not exec", () => {
    const { worktree, ctx } = tree();
    const networkApprovalContext = { host: "registry.npmjs.org", protocol: "https", port: 443 };
    const result = normalize({ type: "command", command: "npm install", cwd: worktree, networkApprovalContext }, ctx);
    expect(result).toEqual({
      ok: true,
      // Round 3 F6: the command stays on the action (argv and operand paths) for classification; npm's
      // method is unknown, so the action is never grantable.
      action: {
        kind: "network",
        argv: ["npm", "install"],
        cwd: worktree,
        paths: [`${worktree}/install`],
        interpreter: false,
        contentDigest: null,
        network: { host: "registry.npmjs.org", port: 443, protocol: "https" },
        unvettedEnv: [],
      },
    });
  });

  test("a permissions request is sandbox_widen", () => {
    const { worktree, ctx } = tree();
    expect(normalize({ type: "permissions", cwd: worktree, paths: ["/etc"] }, ctx)).toMatchObject({
      ok: true,
      action: { kind: "sandbox_widen", paths: [...new Set(["/etc", realpathSync("/etc")])] },
    });
  });

  test.each([{ type: "mcp_elicitation" }, { type: "command", cwd: "/x" }, null, "git status"])(
    "INV-AUTHZ-004: an unknown or malformed request is a classification error (%p)",
    (request) => {
      expect(normalize(request, tree().ctx)).toMatchObject({ ok: false, error: { code: "unknown_request" } });
    },
  );
});
