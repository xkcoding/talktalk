// The rule shape (design.md D2): an id, a matcher over the normalized action, the reasons or effect it
// adds, its source, and fixture rows (at least one positive and one negative) that the rule-table
// test runs. The table is data the owner reviews (rules/RULES.md, task 3.2).
import type { Action, ActionKind, NetworkDestination, Reason } from "../action.ts";
import type { Grant, MandateScope } from "../mandate/model.ts";
import { pathCandidates } from "./argv.ts";
import { parseVetted } from "./readonly.ts";

export interface RuleContext {
  readonly scope: MandateScope;
  readonly grants: readonly Grant[];
  /** True when the text contains a secret (C3 redaction patterns and injected exact values). */
  readonly secretFound: (text: string) => boolean;
}

/** `classify` adds reasons; `deny` refuses (unless an S5 reason sends it to the owner); `owner` always asks. */
type RuleEffect = "classify" | "deny" | "owner";

export interface Rule {
  readonly id: string;
  readonly effect: RuleEffect;
  readonly reasons: readonly Reason[];
  /** What the rule matches, in words the owner reviews. */
  readonly matches: string;
  readonly source: string;
  readonly match: (action: Action, ctx: RuleContext) => boolean;
  readonly fixtures: { readonly positive: readonly Action[]; readonly negative: readonly Action[] };
}

// ─── Fixture builders (worktree `/wt`) ───────────────────────────────────────────────────────────

const FIXTURE_WORKTREE = "/wt";

const resolve = (arg: string, cwd: string): string => {
  const parts: string[] = [];
  for (const part of (arg.startsWith("/") ? arg : `${cwd}/${arg}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
};

/** An exec action from a space-separated command (fixture text has no quoting). */
export function exec(command: string, overrides: Partial<Action> = {}): Action {
  const argv = command.split(" ").filter((word) => word.length > 0);
  const cwd = overrides.cwd ?? FIXTURE_WORKTREE;
  const paths = pathCandidates(argv).map((arg) => resolve(arg, cwd));
  const readOnly = parseVetted(argv)?.namesFile === false;
  const base = {
    kind: "exec" as const,
    argv,
    cwd,
    paths: [...new Set(paths)],
    interpreter: false,
    contentDigest: null,
  };
  return { ...base, readOnly, recursiveRead: false, ...overrides };
}

export function file(of: Extract<ActionKind, "write" | "create" | "delete" | "move">, ...paths: string[]): Action {
  return {
    kind: of,
    argv: [],
    cwd: FIXTURE_WORKTREE,
    paths: paths.map((path) => resolve(path, FIXTURE_WORKTREE)),
    interpreter: false,
    contentDigest: null,
  };
}

export function net(host: string, port = 443, method?: string): Action {
  const network: NetworkDestination =
    method === undefined ? { host, port, protocol: "https" } : { host, port, protocol: "https", method };
  return {
    kind: "network",
    argv: [],
    cwd: FIXTURE_WORKTREE,
    paths: [],
    network,
    interpreter: false,
    contentDigest: null,
  };
}

export function kind(of: ActionKind): Action {
  return { kind: of, argv: [], cwd: FIXTURE_WORKTREE, paths: [], interpreter: false, contentDigest: null };
}

/** The scope fixtures are classified against: worktree `/wt`, registry GETs. */
export const FIXTURE_SCOPE: MandateScope = {
  worktree: FIXTURE_WORKTREE,
  readPaths: [`${FIXTURE_WORKTREE}/**`],
  writePaths: [`${FIXTURE_WORKTREE}/**`],
  exec: { allow: [], deny: [] },
  prefixAllowlist: [],
  network: { hosts: ["registry.npmjs.org"], methods: ["GET", "HEAD"] },
  tools: [],
  secrets: [],
  externalEffects: [],
};
