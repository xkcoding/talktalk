import { describe, expect, test } from "bun:test";

import type { Action } from "../action.ts";
import { matcherFor } from "../grants/match.ts";
import type { Mandate } from "../mandate/model.ts";
import { execAction, fileAction, grant, mandate, mandateWith, networkAction, WORKTREE } from "../testing/builders.ts";
import { decide } from "./decide.ts";

const run = (action: Action, held: Mandate = mandateWith({})) => decide({ action, mandate: held });
const exactGrant = (action: Action, n = 1) => {
  const matcher = matcherFor(action);
  if (matcher === undefined) throw new Error("not grantable");
  return grant(matcher, n);
};
const push = execAction(["git", "push", "origin", "change/x"]);

describe("allow only inside scope with an exact match (INV-AUTHZ-007)", () => {
  test("INV-AUTHZ-007: an exact template argv is allowed with the rule id", () => {
    const held = mandateWith({ exec: { allow: [["wc", "-l", "README.md"]], deny: [] } });
    expect(run(execAction(["wc", "-l", "README.md"]), held)).toMatchObject({
      outcome: "allow",
      decider: { kind: "rule", id: "mandate.exec.allow" },
      options: [],
    });
  });

  test("INV-AUTHZ-007: a grant for `ls src` does not match `ls src docs`", () => {
    const granted = exactGrant(execAction(["ls", "src"]));
    const held = mandateWith({}, [granted]);
    expect(run(execAction(["ls", "src"]), held)).toMatchObject({
      outcome: "allow",
      decider: { kind: "grant", id: granted.id },
    });
    expect(run(execAction(["ls", "src", "docs"]), held)).toMatchObject({ outcome: "owner", reasons: ["scope"] });
  });

  test("INV-AUTHZ-007: the prefix allowlist allows `ls -la src` for prefix `ls`", () => {
    const held = mandateWith({ prefixAllowlist: [["ls"]] });
    expect(run(execAction(["ls", "-la", "src"]), held)).toMatchObject({
      outcome: "allow",
      decider: { kind: "rule", id: "mandate.prefix-allowlist" },
    });
    expect(run(execAction(["ls"], { cwd: "/tmp" }), held)).toMatchObject({ outcome: "owner" });
  });

  test("INV-AUTHZ-002: an interpreter is never allowed by prefix or template argv, even if a stored mandate lists it", () => {
    const held = mandateWith({ prefixAllowlist: [["bun"]], exec: { allow: [["bun", "x.ts"]], deny: [] } });
    const action = execAction(["bun", "x.ts"], { interpreter: true, contentDigest: `sha256:${"a".repeat(64)}` });
    expect(run(action, held)).toMatchObject({ outcome: "owner", reasons: ["interpreter", "scope"] });
  });

  test("a file write inside the worktree is allowed by the write paths", () => {
    expect(run(fileAction("write", `${WORKTREE}/src/a.ts`))).toMatchObject({
      outcome: "allow",
      decider: { kind: "rule", id: "mandate.write-paths" },
    });
  });

  test("an action with no reasons that matches no rule goes to the owner with reason scope at tier 1", () => {
    // Round 4: a program off the vetted list is never grantable, so Allow for task is not offered.
    expect(run(execAction(["make-believe-tool"]))).toMatchObject({
      outcome: "owner",
      reasons: ["scope"],
      tier: 1,
      options: ["allow_once", "deny"],
    });
    expect(run(execAction(["cat", "/tmp/notes.txt"]))).toMatchObject({
      outcome: "owner",
      reasons: ["scope"],
      options: ["allow_once", "allow_for_task", "deny"],
    });
  });
});

describe("deny rules", () => {
  test("a command on the mandate's deny list is denied with the rule id and a reason for the agent", () => {
    const held = mandateWith({ exec: { allow: [], deny: [["rm", "-rf"]] } });
    const decision = run(execAction(["rm", "-rf", "build"], { paths: [`${WORKTREE}/build`] }), held);
    expect(decision).toMatchObject({ outcome: "deny", decider: { kind: "rule", id: "mandate.exec.deny[0]" } });
    expect(decision.denyMessage).toContain("mandate.exec.deny[0]");
  });

  test("a hard-deny rule denies `sudo`", () => {
    expect(run(execAction(["sudo", "ls"]))).toMatchObject({
      outcome: "deny",
      decider: { kind: "rule", id: "deny.privilege" },
    });
  });
});

describe("INV-AUTHZ-001 the S5 hard list always reaches the owner", () => {
  test("INV-AUTHZ-001: `git push` is owner with reason external even when allowed, granted and denied by the mandate", () => {
    // A stored grant for the exact argv (matcherFor no longer creates one for git).
    const stored = grant({ type: "exec", argv: push.argv, cwd: push.cwd, digest: null });
    const held = mandateWith({ exec: { allow: [push.argv], deny: [push.argv] }, prefixAllowlist: [["git", "push"]] }, [
      stored,
    ]);
    expect(run(push, held)).toMatchObject({
      outcome: "owner",
      reasons: ["external"],
      decider: { kind: "pending_owner" },
    });
  });

  test.each(
    [
      ["git", "push", "--force-with-lease", "origin", "change/x"],
      ["git", "push", "origin", "+change/x"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("INV-AUTHZ-001: a force push ($text) is irreversible and never offers Allow for task", ({ argv }) => {
    const decision = run(execAction(argv));
    expect(decision).toMatchObject({ outcome: "owner", tier: 3, options: ["allow_once", "deny"] });
    expect(decision.reasons).toContain("irreversible");
    expect(decision.grantPreview).toBeUndefined();
  });

  test.each([
    fileAction("write", `${WORKTREE}/AGENTS.md`),
    fileAction("write", `${WORKTREE}/CLAUDE.md`),
    fileAction("create", `${WORKTREE}/.claude/settings.json`),
    fileAction("create", `${WORKTREE}/.codex/config.toml`),
    fileAction("write", `${WORKTREE}/.agents/hooks.json`),
    fileAction("write", `${WORKTREE}/.omp/hooks/pre/x.ts`),
    fileAction("write", `${WORKTREE}/lefthook.yml`),
    fileAction("write", `${WORKTREE}/.github/workflows/ci.yml`),
    fileAction("create", `${WORKTREE}/.git/hooks/pre-commit`),
    execAction(["git", "config", "core.hooksPath", "/tmp/h"]),
  ])(
    "INV-AUTHZ-001: a trust-configuration change goes to the owner with reason trust_config at tier 3 (%#)",
    (action) => {
      expect(run(action)).toMatchObject({
        outcome: "owner",
        reasons: ["trust_config"],
        tier: 3,
        options: ["allow_once", "deny"],
      });
    },
  );

  test.each(
    [
      ["git", "reset", "--hard"],
      ["git", "clean", "-f"],
      ["git", "checkout", "--", "."],
      ["git", "stash", "drop"],
    ].map((argv) => ({ argv, text: argv.join(" ") })),
  )("INV-AUTHZ-001: `$text` is owner with reason irreversible", ({ argv }) => {
    expect(run(execAction(argv), mandateWith({ prefixAllowlist: [["git"]] }))).toMatchObject({
      outcome: "owner",
      reasons: ["irreversible"],
    });
  });

  test("INV-AUTHZ-001: a sandbox widening request goes to the owner and never offers a session-wide or task-wide scope", () => {
    const action: Action = { ...fileAction("write", "/etc"), kind: "sandbox_widen" };
    const decision = run(action);
    expect(decision).toMatchObject({ outcome: "owner", reasons: ["sandbox_widen"], options: ["allow_once", "deny"] });
    expect(decision.grantPreview).toBeUndefined();
  });
});

describe("owner decisions carry the options and the exact grant", () => {
  test("a tier-2 action lists Allow once, Allow for task and Deny with the exact matcher before the owner chooses", () => {
    const decision = run(networkAction("api.example.com", 443, "https", "GET"));
    expect(decision).toMatchObject({
      outcome: "owner",
      reasons: ["external"],
      tier: 2,
      options: ["allow_once", "allow_for_task", "deny"],
      grantPreview: {
        text: "network GET api.example.com:443/https",
        matcher: { type: "network", port: 443, method: "GET" },
      },
    });
  });

  test("an inferred mandate authorizes nothing until confirmed", () => {
    const inferred = mandate({ intent: "inferred" });
    expect(run(fileAction("write", `${WORKTREE}/src/a.ts`), inferred)).toMatchObject({
      outcome: "owner",
      reasons: ["unconfirmed_intent", "scope"],
    });
  });

  test("every decision records the rule-set version and the mandate version", () => {
    expect(run(push)).toMatchObject({ ruleSetVersion: expect.stringMatching(/^authz-rules\//), mandateVersion: 1 });
  });
});
