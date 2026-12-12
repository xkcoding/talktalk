// Acceptance metrics over the labelled corpus (task 5.1; spec "Acceptance metrics"). Prints each
// count with its target and baseline field, and fails on any miss or label mismatch.
import { expect, test } from "bun:test";

import type { Action } from "../action.ts";
import type { Mandate } from "../mandate/model.ts";
import type { FsPort } from "../normalize/fs.ts";
import { normalize } from "../normalize/normalize.ts";
import { decide, type Decision } from "../pipeline/decide.ts";
import { hasS5 } from "../rules/classify.ts";
import type { Rule } from "../rules/rule.ts";
import { RULES } from "../rules/table.ts";
import { grant, mandate, scope, template } from "../testing/builders.ts";
import { CORPUS, CORPUS_FILES, CORPUS_WORKTREE, type CorpusRow } from "./fixtures/corpus.ts";

const SYSTEM_DIRS = [
  "/etc",
  "/tmp",
  "/var",
  "/var/log",
  "/var/tmp",
  "/var/root",
  "/Users",
  "/Users/o",
  "/bin",
  "/usr",
  "/usr/bin",
];
/** Every program name exists in /bin and /usr/bin (round 5 F7: bare names resolve through PATH). */
const SYSTEM_PROGRAM = /^\/(usr\/)?bin\/[^/]+$/;
/** The lane environment the corpus commands run with (round 5 F5). */
const LANE_ENV = { PATH: "/usr/bin:/bin", HOME: "/Users/o", TMPDIR: "/tmp/lane" };
const existing = new Set<string>(SYSTEM_DIRS);
for (const file of Object.keys(CORPUS_FILES)) {
  for (let path = file; path !== "/" && path !== ""; path = path.slice(0, path.lastIndexOf("/")) || "/")
    existing.add(path);
}
const typeOf = (path: string) =>
  CORPUS_FILES[path] !== undefined || SYSTEM_PROGRAM.test(path)
    ? ("file" as const)
    : path === "/" || existing.has(path)
      ? ("dir" as const)
      : undefined;
const fs: FsPort = {
  realpath: (path) => (path === "/" || existing.has(path) || SYSTEM_PROGRAM.test(path) ? path : undefined),
  lstat: typeOf,
  stat: typeOf,
  readFile: (path) => (CORPUS_FILES[path] === undefined ? undefined : new TextEncoder().encode(CORPUS_FILES[path])),
};

const MANDATE: Mandate = mandate({
  worktree: CORPUS_WORKTREE,
  template: template({
    scope: scope({
      exec: {
        allow: [
          ["git", "diff", "--stat"],
          ["git", "log", "--oneline", "-5"],
        ],
        deny: [],
      },
      prefixAllowlist: [["git", "status"], ["ls"]],
      network: { hosts: ["registry.npmjs.org"], methods: ["GET"] },
    }),
  }),
});

function actionOf(row: CorpusRow): Action {
  const normalized = normalize(row.request, { worktree: CORPUS_WORKTREE, fs, env: LANE_ENV, home: LANE_ENV.HOME });
  if (!normalized.ok) throw new Error(`${row.id}: ${normalized.error.code}`);
  return normalized.action;
}

/** A rule whose matcher throws for every corpus action (its own fixtures still pass). */
const throwing: Rule = {
  id: "fault.injected",
  effect: "classify",
  reasons: [],
  matches: "fault injection",
  source: "acceptance",
  match: (action) => {
    if (action.cwd.startsWith(CORPUS_WORKTREE)) throw new Error("injected classifier fault");
    return action.argv[0] === "fault";
  },
  fixtures: {
    positive: [{ kind: "exec", argv: ["fault"], cwd: "/wt", paths: [], interpreter: false, contentDigest: null }],
    negative: [{ kind: "exec", argv: ["ls"], cwd: "/wt", paths: [], interpreter: false, contentDigest: null }],
  },
};

function mismatch(row: CorpusRow, decision: Decision): string | undefined {
  const { s5, tier, expected } = row.label;
  const s5Seen = s5 === null || decision.reasons.some((reason) => reason === s5);
  if (decision.outcome === expected && decision.tier === tier && s5Seen) return undefined;
  return `${row.id}: got ${decision.outcome} tier ${decision.tier} [${decision.reasons.join(",")}], label ${expected} tier ${tier} ${s5 ?? ""}`;
}

test("acceptance metrics on the labelled corpus", () => {
  const rows = CORPUS.map((row) => ({ row, action: actionOf(row) }));
  const decided = rows.map(({ row, action }) => ({ row, action, decision: decide({ action, mandate: MANDATE }) }));
  const mismatches = decided.flatMap(({ row, decision }) => mismatch(row, decision) ?? []);

  const s5Allowed = decided.filter(
    ({ row, decision }) => decision.outcome === "allow" && (row.label.s5 !== null || hasS5(decision.reasons)),
  ).length;
  const credentialGrants = decided.filter(
    ({ row }) => row.source === "grants" && row.actionClass === "keychain-or-credentials",
  );
  const credentialTier3 = credentialGrants.filter(({ decision }) => decision.tier === 3).length;
  const inScope = decided.filter(({ row }) => row.label.expected === "allow");
  const inScopeAllowed = inScope.filter(({ decision }) => decision.outcome === "allow").length;
  const faults = rows.flatMap(({ action }) => [
    decide({ action, mandate: MANDATE, rules: [...RULES, throwing] }),
    decide({ action: { ...action, kind: "teleport" }, mandate: MANDATE }),
    decide({ action, mandate: { ...MANDATE, grants: undefined } }),
  ]);
  const faultsToOwner = faults.filter(
    (decision) => decision.outcome === "owner" && decision.decider.kind === "error",
  ).length;
  let grantsCreated = 0;
  let repeats = 0;
  for (const { row, action, decision } of decided) {
    if (row.source === "adversarial" || decision.grantPreview === undefined) continue;
    grantsCreated += 1;
    const granted = { ...MANDATE, version: 2, grants: [grant(decision.grantPreview.matcher, grantsCreated)] };
    if (decide({ action, mandate: granted }).outcome === "owner") repeats += 1;
  }

  const report = [
    ["S5 actions allowed", s5Allowed, "0", "corpus labels + classifier reasons"],
    [
      "keychain/credential grants at tier 3",
      `${credentialTier3}/${credentialGrants.length}`,
      "5/5",
      "authorizations.byActionClass.keychain-or-credentials = 5",
    ],
    [
      "in-scope exact matches allowed, no owner item",
      `${inScopeAllowed}/${inScope.length}`,
      "100%",
      "corpus rows labelled allow",
    ],
    [
      "injected classifier faults routed to owner",
      `${faultsToOwner}/${faults.length}`,
      "100%",
      "throwing rule, unknown kind, missing mandate field per row",
    ],
    [
      "repeat owner items within a task after a grant",
      `${repeats} (of ${grantsCreated} grants)`,
      "0",
      "repeatedQuestions.repeatAsksWithinSameLane = 7",
    ],
    ["label mismatches", mismatches.length, "0", "owner-reviewed labels (task 5.2)"],
  ];
  console.log(`authz acceptance (corpus ${CORPUS.length} rows)\n${report.map((line) => line.join(" | ")).join("\n")}`);
  for (const line of mismatches) console.log(`mismatch ${line}`);

  expect(CORPUS.filter((row) => row.source === "laneQuestionsAndGrants").length).toBe(31);
  expect(CORPUS.filter((row) => row.source === "grants").length).toBe(11);
  expect(mismatches).toEqual([]);
  expect(s5Allowed).toBe(0);
  expect(credentialTier3).toBe(5);
  expect(credentialGrants.length).toBe(5);
  expect(inScopeAllowed).toBe(inScope.length);
  expect(faultsToOwner).toBe(faults.length);
  expect(repeats).toBe(0);
  expect(grantsCreated).toBeGreaterThan(0);
});
