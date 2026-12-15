// Row schemas of the owner channel (design.md D14, spec "Row schemas"). Rows are discriminated by
// `entity` and carry `{entity, id, version, asOf}`; state-table rows add `{state, since, reason?}`.
import {
  absPath,
  answerValue,
  candidate,
  changeId,
  digest,
  generation,
  label,
  note,
  options,
  requestKey,
  sha,
  shortText,
  version,
} from "../fields.ts";
import { CI_STATES, PR_STATES } from "../keys.ts";
import { stateRow } from "../projection.ts";
import { DECISIONS, RISK_IDS } from "../risks.ts";
import { s, type Infer } from "../schema.ts";
import { ENTITY_IDS } from "../states.ts";

export const TASK_KINDS = ["change", "free", "review", "propose"] as const;
/** Slice 1 dispatches only these; `review` and `propose` are reserved for Slices 3–4. */
export const SLICE1_TASK_KINDS = ["change", "free"] as const;
export const ACTION_KINDS = [
  "exec",
  "write",
  "create",
  "delete",
  "move",
  "network",
  "git_push",
  "merge",
  "send",
  "secret_use",
  "trust_config",
  "sandbox_widen",
  "question",
  "other",
] as const;
export const ATTENTION_KINDS = [
  "approval",
  "question",
  "review",
  "merge",
  "unknown_outcome",
  "blocked",
  "credential",
  "source",
] as const;
export const ATTENTION_STATES = ["open", "answered", "superseded"] as const;
export const CREDENTIAL_KINDS = ["api_key", "token", "cookie", "password", "other"] as const;
export const DRIVERS = ["codex"] as const;
export const NOTIFICATION_PERMISSIONS = ["unknown", "authorized", "provisional", "denied", "not_determined"] as const;

const strings = (max: number, length = 4096) => s.array(s.string({ max: length }), { max });
const argv = s.array(s.string({ max: 4096 }), { min: 1, max: 256 });
const rowBase = { version, asOf: s.timestamp() };
const origin = { taskId: s.id("task"), attemptId: s.id("attempt"), generation };

/** Proxy URL without userinfo (credentials never travel in settings). */
const proxyUrl = s.refine(s.string({ min: 1, max: 2048 }), (text) => {
  if (!URL.canParse(text)) return "must be a URL";
  const url = new URL(text);
  return url.username === "" && url.password === "" ? undefined : "must not contain userinfo";
});
export const ProxySettings = s.object({
  http: s.optional(proxyUrl),
  https: s.optional(proxyUrl),
  noProxy: s.optional(strings(256, 255)),
});

export const RepoCheck = s.object({
  id: s.string({ min: 1, max: 64 }),
  argv,
  source: s.enum(["detected", "owner"]),
  sideEffects: s.enum(["none", "external"]),
});

export const TemplateScope = s.object({
  readPaths: s.array(absPath, { max: 256 }),
  writePaths: s.array(absPath, { max: 256 }),
  exec: s.object({ allow: s.array(argv, { max: 256 }), deny: s.array(argv, { max: 256 }) }),
  prefixAllowlist: s.array(argv, { max: 256 }),
  network: s.object({ hosts: strings(256, 255), methods: strings(16, 16) }),
  secrets: s.array(
    s.object({ credentialId: s.id("cred"), envName: s.string({ min: 1, max: 128, pattern: /^[A-Z_][A-Z0-9_]*$/ }) }),
    { max: 64 },
  ),
});
export const TemplateBudget = s.object({
  maxTurns: s.int({ min: 1 }),
  maxFixRounds: s.int({ min: 0, max: 2 }),
  wallClockMs: s.int({ min: 1 }),
});

export const TaskRow = stateRow("task", s.id("task"), {
  kind: s.enum(TASK_KINDS),
  repoId: s.id("repo"),
  changeId: s.optional(changeId),
  title: s.string({ max: 500 }),
  instanceId: s.id("agent"),
  attemptId: s.id("attempt"),
  generation,
  fixRounds: s.object({ used: s.int({ min: 0 }), max: s.int({ min: 0, max: 2 }) }),
  candidate: s.optional(candidate),
  branch: s.optional(s.string({ max: 255 })),
  worktreePath: s.optional(absPath),
  pr: s.optional(
    s.object({
      number: s.int({ min: 1 }),
      url: s.string({ max: 2048 }),
      state: s.enum(PR_STATES),
      ci: s.enum(CI_STATES),
    }),
  ),
  evidenceId: s.optional(s.id("evidence")),
  coverageGaps: strings(64, 200),
  reviewItemsOpen: s.int({ min: 0 }),
});

export const QuestionRow = s.refine(
  stateRow("question", s.id("question"), {
    ...origin,
    requestKey: s.optional(requestKey),
    source: s.enum(["agent_request", "tt_ask"]),
    text: note,
    options,
    answer: s.optional(answerValue),
    answeredBy: s.optional(s.literal("owner")),
  }),
  (row) =>
    (row.source === "agent_request") === (row.requestKey !== undefined)
      ? undefined
      : "requestKey is present iff source is agent_request",
);

export const ApprovalRow = stateRow("approval", s.id("approval"), {
  ...origin,
  requestKey,
  action: s.object({
    kind: s.enum(ACTION_KINDS),
    summary: s.string({ max: 2000 }),
    argv: s.optional(s.array(s.string({ max: 4096 }), { max: 256 })),
    cwd: s.optional(absPath),
    paths: s.optional(strings(256, 1024)),
    host: s.optional(s.string({ max: 255 })),
    port: s.optional(s.int({ min: 1, max: 65535 })),
    protocol: s.optional(s.string({ max: 32 })),
    contentDigest: s.optional(digest),
  }),
  risks: s.array(s.enum(RISK_IDS), { max: RISK_IDS.length }),
  tier: s.int({ min: 1, max: 3 }),
  flags: s.array(s.enum(["interpreter"]), { max: 1 }),
  offers: s.array(s.enum(DECISIONS), { min: 1, max: DECISIONS.length }),
  grantPreview: s.optional(s.string({ max: 2000 })),
  decision: s.optional(s.enum(DECISIONS)),
  decidedBy: s.optional(s.oneOf([s.literal("owner"), s.object({ ruleId: s.string({ min: 1, max: 128 }) })])),
  note: s.optional(note),
});

const taskOrigin = s.object({ ...origin, requestKey: s.optional(requestKey) });
export const AttentionRow = s.refine(
  s.object({
    entity: s.literal("attention"),
    id: s.id("attention"),
    ...rowBase,
    kind: s.enum(ATTENTION_KINDS),
    origin: s.oneOf([taskOrigin, s.object({ credentialId: s.id("cred") })]),
    subject: s.object({ entity: s.enum(ENTITY_IDS), id: s.string({ min: 1, max: 64 }) }),
    question: note,
    options,
    dedupeKey: s.string({ min: 1, max: 512 }),
    state: s.enum(ATTENTION_STATES),
    since: s.timestamp(),
  }),
  (row) => {
    if (row.kind !== "approval" && row.kind !== "question") return undefined;
    if (!("attemptId" in row.origin)) return `a ${row.kind} item needs a task origin`;
    return row.kind === "approval" && row.origin.requestKey === undefined
      ? "an approval item needs requestKey"
      : undefined;
  },
);

export const CounterRow = s.object({
  entity: s.literal("counter"),
  id: s.literal("needs_you"),
  ...rowBase,
  value: s.int({ min: 0 }),
});

export const AgentRow = stateRow("agent", s.id("agent"), {
  driver: s.enum(DRIVERS),
  label,
  binaryPath: absPath,
  model: s.optional(s.string({ max: 128 })),
  cliVersion: s.optional(s.string({ max: 64 })),
  pinnedVersions: strings(32, 64),
  capabilities: s.object({
    resume: s.boolean(),
    cancel: s.boolean(),
    approvalCoverage: strings(32, 64),
    ownSandbox: s.boolean(),
    structuredQuestions: s.boolean(),
    rejectedToolEndsTurn: s.boolean(),
  }),
  coverageGaps: strings(64, 200),
});

export const CredentialRow = stateRow("credential", s.id("cred"), {
  service: shortText,
  account: shortText,
  kind: s.enum(CREDENTIAL_KINDS),
  usedBy: s.array(s.id("template"), { max: 256 }),
});

const decider = s.oneOf([s.literal("owner"), s.literal("code"), s.object({ ruleId: s.string({ min: 1, max: 128 }) })]);
export const StepRow = stateRow("step", s.id("step"), {
  ...origin,
  ordinal: s.int({ min: 0 }),
  title: s.string({ max: 500 }),
  detail: s.optional(note),
  decider: s.optional(decider),
});

export const EvidenceRow = s.object({
  entity: s.literal("evidence"),
  id: s.id("evidence"),
  ...rowBase,
  ...origin,
  candidate,
  checks: s.array(
    s.object({
      id: s.string({ min: 1, max: 64 }),
      source: s.enum(["task", "default", "tamper"]),
      taskRef: s.optional(s.string({ max: 200 })),
      argv: s.optional(argv),
      exitCode: s.optional(s.int()),
      durationMs: s.optional(s.int({ min: 0 })),
      outputDigest: s.optional(digest),
      tail: s.optional(s.string({ max: 8192 })),
      result: s.enum(["pass", "fail", "infra_error", "not_run"]),
    }),
    { max: 256 },
  ),
  checklist: s.array(
    s.object({
      id: s.string({ min: 1, max: 64 }),
      text: note,
      kind: s.enum(["manual", "needs_owner_review", "tamper_flag", "external_check"]),
    }),
    { max: 256 },
  ),
  flags: s.array(
    s.object({
      kind: s.enum([
        "verification_changed",
        "tests_removed",
        "checkbox_without_evidence",
        "outside_worktree",
        "secret_in_diff",
      ]),
      detail: note,
    }),
    { max: 64 },
  ),
  ignoredFilesReused: s.boolean(),
});

export const SettingsRow = s.object({
  entity: s.literal("settings"),
  id: s.literal("settings"),
  ...rowBase,
  path: strings(64, 1024),
  proxy: ProxySettings,
  worktreeRoot: absPath,
  laneRuntime: absPath,
  terminalApp: shortText,
  notificationPermission: s.enum(NOTIFICATION_PERMISSIONS),
});

export const RepoRow = s.object({
  entity: s.literal("repo"),
  id: s.id("repo"),
  ...rowBase,
  path: absPath,
  label,
  defaultChecks: s.array(RepoCheck, { max: 64 }),
  checksConfirmed: s.boolean(),
  changes: s.optional(s.object({ ids: s.array(changeId, { max: 256 }), commitSha: sha, truncated: s.boolean() })),
});

export const TemplateRow = s.object({
  entity: s.literal("template"),
  id: s.id("template"),
  ...rowBase,
  repoId: s.id("repo"),
  taskKind: s.enum(SLICE1_TASK_KINDS),
  scope: TemplateScope,
  budget: TemplateBudget,
});

export const Row = s.union("entity", [
  TaskRow,
  ApprovalRow,
  QuestionRow,
  AttentionRow,
  CounterRow,
  AgentRow,
  CredentialRow,
  StepRow,
  EvidenceRow,
  SettingsRow,
  RepoRow,
  TemplateRow,
]);
export type Row = Infer<typeof Row>;
export type RowEntity = Row["entity"];
export const ROW_ENTITIES = Object.keys(Row.node.kind === "tagged" ? Row.node.variants : {});
