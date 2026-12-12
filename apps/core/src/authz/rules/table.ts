// The rule table (design.md D2): one typed list, versioned; decisions record `RULE_SET_VERSION`.
// Reviewed by the owner as rules/RULES.md (generated from this table; a test keeps it in sync).
import { covered, inside } from "../paths.ts";
import { program } from "./argv.ts";
import { EXTERNAL_RULES, IRREVERSIBLE_RULES } from "./external.ts";
import { CREDENTIAL_RULES, TRUST_RULES } from "./protected.ts";
import { exec, file, FIXTURE_SCOPE, kind, net, type Rule, type RuleContext } from "./rule.ts";

/** Bump whenever a rule, matcher or the interpreter list changes. */
export const RULE_SET_VERSION = "authz-rules/2026-12-11.16";

const PRIVILEGE = new Set(["sudo", "su", "doas", "pkexec"]);

const SCOPE_RULES: readonly Rule[] = [
  {
    id: "scope.paths",
    effect: "classify",
    reasons: ["scope"],
    matches:
      "a file change outside the write paths; a command whose cwd is outside the worktree or that names a path outside the read and write paths; a network command that sends a file outside them",
    source: "overview §2.7 (scope, tier 1); round 3 F6",
    match: (action, ctx) => {
      const { scope } = ctx;
      if (["write", "create", "delete", "move"].includes(action.kind))
        return action.paths.some((path) => !covered(path, scope.writePaths));
      const readable = [...scope.readPaths, ...scope.writePaths];
      if (action.kind === "network") return action.paths.some((path) => !covered(path, readable));
      if (action.kind !== "exec") return false;
      return !inside(action.cwd, scope.worktree) || action.paths.some((path) => !covered(path, readable));
    },
    fixtures: {
      positive: [
        file("write", "/etc/hosts"),
        exec("ls /etc"),
        exec("ls", { cwd: "/tmp" }),
        { ...net("registry.npmjs.org", 443, "GET"), paths: ["/etc/hosts"] },
      ],
      negative: [file("write", "/wt/src/a.ts"), exec("ls src"), net("registry.npmjs.org", 443, "GET")],
    },
  },
  {
    id: "scope.environment",
    effect: "classify",
    reasons: ["scope"],
    matches:
      "a command whose environment holds a variable outside the allowlist (normalize/env.ts) other than the mandate's own credential variables, or HOME / TMPDIR inside the worktree: owner, never exact-allowed, never granted",
    source: "round 5 F5 (GREP_OPTIONS, MAGIC, NODE_OPTIONS change what a command reads or runs)",
    match: (action, ctx) => {
      const own = new Set(ctx.scope.secrets.map((secret) => secret.envName));
      return (action.unvettedEnv ?? []).some((name) => !own.has(name));
    },
    fixtures: {
      positive: [exec("grep -e x README.md", { unvettedEnv: ["GREP_OPTIONS"] })],
      negative: [exec("grep -e x README.md"), exec("ls", { unvettedEnv: [] })],
    },
  },
  {
    id: "scope.network-method",
    effect: "classify",
    reasons: ["scope"],
    matches:
      "a network request whose method is unknown or not in the mandate's methods; with no methods listed, every request (the method is the request's own or derived from its curl command, normalize/method.ts)",
    source: "overview §2.7 (mandate network.methods); cross-review #11, round 2 N2",
    match: (action, ctx) => {
      if (action.network === undefined) return false;
      const method = action.network.method;
      return method === undefined || !ctx.scope.network.methods.includes(method.toUpperCase());
    },
    fixtures: {
      positive: [net("registry.npmjs.org", 443, "OPTIONS"), net("registry.npmjs.org")],
      negative: [net("registry.npmjs.org", 443, "GET")],
    },
  },
  {
    id: "interpreter.list",
    effect: "classify",
    reasons: ["interpreter"],
    matches:
      "a command that runs code chosen by its arguments (rules/interpreters.ts: shells, runtimes, package runners and managers, make/just, build tools (cargo, go, swift, gradle, mvn, xcodebuild, …), wrappers, find -exec, every git command, programs inside the worktree)",
    source: 'overview §2.7 RC8; spec "No prefix approval for interpreters"',
    match: (action) => action.kind === "exec" && action.interpreter,
    fixtures: { positive: [exec("sh -c x", { interpreter: true })], negative: [exec("ls")] },
  },
  {
    id: "owner.sandbox-widen",
    effect: "owner",
    reasons: [],
    matches: "requests to widen the agent's sandbox (Codex item/permissions/requestApproval)",
    source: "overview §2.5.1, §2.7; INV-AUTHZ-001",
    match: (action) => action.kind === "sandbox_widen",
    fixtures: { positive: [kind("sandbox_widen")], negative: [kind("exec")] },
  },
];

const DENY_RULES: readonly Rule[] = [
  {
    id: "deny.privilege",
    effect: "deny",
    reasons: [],
    matches: "privilege escalation: `sudo`, `su`, `doas`, `pkexec`",
    source: "overview §2.7 (hard rule → deny); proposed for owner review",
    match: (action) => PRIVILEGE.has(program(action) ?? ""),
    fixtures: { positive: [exec("sudo ls")], negative: [exec("ls")] },
  },
  {
    id: "deny.persistence",
    effect: "deny",
    reasons: [],
    matches: "installing persistent jobs: `launchctl load|bootstrap|enable|submit`, `crontab` other than `-l`",
    source: "overview §2.7 (hard rule → deny); proposed for owner review",
    match: (action) => {
      const name = program(action);
      const sub = action.argv[1] ?? "";
      if (name === "launchctl") return ["load", "bootstrap", "enable", "submit"].includes(sub);
      return name === "crontab" && !action.argv.slice(1).includes("-l");
    },
    fixtures: {
      positive: [exec("launchctl load x.plist"), exec("crontab jobs.txt")],
      negative: [exec("launchctl list"), exec("crontab -l")],
    },
  },
];

export const RULES: readonly Rule[] = [
  ...EXTERNAL_RULES,
  ...IRREVERSIBLE_RULES,
  ...CREDENTIAL_RULES,
  ...TRUST_RULES,
  ...SCOPE_RULES,
  ...DENY_RULES,
];

/** The context fixture rows are classified in. */
export const fixtureContext = (secretFound: (text: string) => boolean): RuleContext => ({
  scope: FIXTURE_SCOPE,
  grants: [],
  secretFound,
});

/**
 * Problems that make a rule set unusable: duplicate ids, a rule without a positive or a negative
 * fixture, a positive row it does not match or a negative row it matches. The pipeline treats any
 * problem as a rule-set load failure (owner).
 */
export function ruleSetProblems(rules: readonly Rule[], ctx: RuleContext): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) problems.push(`${rule.id}: duplicate id`);
    seen.add(rule.id);
    if (rule.fixtures.positive.length === 0) problems.push(`${rule.id}: no positive fixture`);
    if (rule.fixtures.negative.length === 0) problems.push(`${rule.id}: no negative fixture`);
    rule.fixtures.positive.forEach((row, i) => {
      if (!rule.match(row, ctx)) problems.push(`${rule.id}: positive[${i}] does not match`);
    });
    rule.fixtures.negative.forEach((row, i) => {
      if (rule.match(row, ctx)) problems.push(`${rule.id}: negative[${i}] matches`);
    });
  }
  return problems;
}
