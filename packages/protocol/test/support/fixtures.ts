// Valid fixtures for every owner message, row and command (builders with overrides), and the
// walker that derives one invalid fixture per required field.
import { decodeNode, isPlainObject, type Node } from "../../src/index.ts";

export const BODY = "01JF3Q5Z8X9T2W4V6R7S8M0N1P";
export const id = <P extends string>(prefix: P) => `${prefix}_${BODY}` as const;
export const AT = "2026-12-10T09:04:00.000Z";
export const SHA = "a".repeat(40);
export const DIGEST = `sha256:${"b".repeat(64)}`;
export const REQUEST_KEY = `${id("lane")}/1/n41`;

const base = (entity: string, rowId: string) => ({ entity, id: rowId, version: 3, asOf: AT });
const stateBase = (entity: string, rowId: string, state: string) => ({ ...base(entity, rowId), state, since: AT });
const origin = { taskId: id("task"), attemptId: id("attempt"), generation: 1 };
const candidate = { candidateSha: SHA, headSha: SHA, dirtyDigest: DIGEST, targetSha: SHA };
const check = { id: "unit", argv: ["bun", "test"], source: "detected", sideEffects: "none" };
const scope = {
  readPaths: ["/repo"],
  writePaths: ["/repo/src"],
  exec: { allow: [["bun", "test"]], deny: [["rm"]] },
  prefixAllowlist: [["git", "status"]],
  network: { hosts: ["registry.npmjs.org"], methods: ["GET"] },
  secrets: [{ credentialId: id("cred"), envName: "NPM_TOKEN" }],
};
const budget = { maxTurns: 20, maxFixRounds: 2, wallClockMs: 3_600_000 };

export const ROWS = {
  task: {
    ...stateBase("task", id("task"), "awaiting_merge"),
    reason: "ci_failed",
    kind: "change",
    repoId: id("repo"),
    changeId: "protocol-states-and-wire",
    title: "Protocol",
    instanceId: id("agent"),
    attemptId: id("attempt"),
    generation: 1,
    fixRounds: { used: 1, max: 2 },
    candidate,
    branch: "change/protocol",
    worktreePath: "/wt/protocol",
    pr: { number: 7, url: "https://example.test/pr/7", state: "open", ci: "red" },
    evidenceId: id("evidence"),
    coverageGaps: [],
    reviewItemsOpen: 0,
  },
  approval: {
    ...stateBase("approval", id("approval"), "pending"),
    ...origin,
    requestKey: REQUEST_KEY,
    action: { kind: "exec", summary: "run tests", argv: ["bun", "test"], cwd: "/wt/protocol" },
    risks: ["external", "credential"],
    tier: 3,
    flags: [],
    offers: ["allow_once", "deny"],
  },
  question: {
    ...stateBase("question", id("question"), "pending"),
    ...origin,
    requestKey: REQUEST_KEY,
    source: "agent_request",
    text: "Which branch?",
    options: [{ id: "main", label: "main" }],
  },
  attention: {
    ...base("attention", id("attention")),
    kind: "approval",
    origin: { ...origin, requestKey: REQUEST_KEY },
    subject: { entity: "approval", id: id("approval") },
    question: "Allow?",
    options: [],
    dedupeKey: `approval:${REQUEST_KEY}`,
    state: "open",
    since: AT,
  },
  counter: { ...base("counter", "needs_you"), value: 1 },
  agent: {
    ...stateBase("agent", id("agent"), "untested"),
    driver: "codex",
    label: "Codex",
    binaryPath: "/usr/local/bin/codex",
    cliVersion: "0.99.0",
    pinnedVersions: ["0.98.0"],
    capabilities: {
      resume: true,
      cancel: true,
      approvalCoverage: ["exec"],
      ownSandbox: true,
      structuredQuestions: true,
      rejectedToolEndsTurn: false,
    },
    coverageGaps: [],
  },
  credential: {
    ...stateBase("credential", id("cred"), "valid"),
    service: "npm",
    account: "me",
    kind: "token",
    usedBy: [],
  },
  step: {
    ...stateBase("step", id("step"), "failed"),
    ...origin,
    ordinal: 2,
    title: "bun test",
    decider: { ruleId: "r1" },
  },
  evidence: {
    ...base("evidence", id("evidence")),
    ...origin,
    candidate,
    checks: [{ id: "unit", source: "task", argv: ["bun", "test"], exitCode: 0, durationMs: 10, result: "pass" }],
    checklist: [{ id: "c1", text: "Looks right", kind: "manual" }],
    flags: [{ kind: "tests_removed", detail: "test/a.test.ts" }],
    ignoredFilesReused: false,
  },
  settings: {
    ...base("settings", "settings"),
    path: ["/usr/bin"],
    proxy: { https: "http://proxy.local:8080", noProxy: ["localhost"] },
    worktreeRoot: "/wt",
    laneRuntime: "/run/l",
    terminalApp: "Terminal",
    notificationPermission: "authorized",
  },
  repo: {
    ...base("repo", id("repo")),
    path: "/repo",
    label: "talktalk",
    defaultChecks: [check],
    checksConfirmed: true,
  },
  template: { ...base("template", id("template")), repoId: id("repo"), taskKind: "change", scope, budget },
} as const;

export const COMMAND_ARGS = {
  "task.dispatch": { repoId: id("repo"), kind: "change", changeId: "protocol", instanceId: id("agent") },
  "task.cancel": { taskId: id("task") },
  "task.retry": { taskId: id("task") },
  "task.sendBack": { taskId: id("task"), note: "please fix" },
  "task.accept": { taskId: id("task"), candidateSha: SHA, confirmedItemIds: ["c1"] },
  "task.discard": { taskId: id("task") },
  "task.resolveUnknown": { taskId: id("task"), resolution: "review" },
  "task.openLane": { taskId: id("task") },
  "task.openPr": { taskId: id("task") },
  "task.refreshMerge": { taskId: id("task") },
  "attention.answer": { attentionId: id("attention"), answer: { decision: "allow_once", note: "ok" } },
  "approval.resend": { approvalId: id("approval") },
  "question.resend": { questionId: id("question") },
  "agent.configure": { driver: "codex", binaryPath: "/usr/local/bin/codex" },
  "agent.recheck": { instanceId: id("agent") },
  "agent.optIn": { instanceId: id("agent"), cliVersion: "0.99.0" },
  "credential.set": { service: "npm", account: "me", kind: "token", value: "npm_s3cr3t" },
  "credential.check": { credentialId: id("cred") },
  "credential.remove": { credentialId: id("cred") },
  "settings.update": { patch: { proxy: { http: "http://proxy.local:8080" }, terminalApp: "iTerm" } },
  "repo.add": { path: "/repo" },
  "repo.remove": { repoId: id("repo") },
  "repo.confirmChecks": { repoId: id("repo"), checks: [check] },
  "template.save": { template: { repoId: id("repo"), taskKind: "change", scope, budget } },
  "template.remove": { templateId: id("template") },
} as const;

export const CLIENT_FRAMES = {
  hello: {
    type: "hello",
    client: { kind: "shell", version: "0.1.0" },
    mode: "full",
    protocolVersion: { major: 1, minor: 0 },
    token: null,
  },
  subscribe: { type: "subscribe", subscriptionId: id("sub"), topics: ["tasks", `steps:${id("task")}`] },
  unsubscribe: { type: "unsubscribe", subscriptionId: id("sub") },
  command: { type: "command", commandId: id("cmd"), name: "task.cancel", args: { taskId: id("task") } },
  ping: { type: "ping", nonce: 1 },
  presence: { type: "presence", focused: true, visible: [{ entity: "task", id: id("task") }] },
} as const;

export const CORE_FRAMES = {
  welcome: {
    type: "welcome",
    coreVersion: "0.1.0",
    protocolVersion: { major: 1, minor: 0 },
    bootId: id("boot"),
    serverTime: AT,
  },
  snapshot: {
    type: "snapshot",
    subscriptionId: id("sub"),
    asOf: AT,
    seq: 40,
    chunk: { index: 0, last: true },
    rows: [ROWS.task, ROWS.counter],
  },
  changed: { type: "changed", subscriptionId: id("sub"), seq: 41, entity: "task", id: id("task"), row: ROWS.task },
  result: {
    type: "result",
    commandId: id("cmd"),
    ok: true,
    receipt: { commandId: id("cmd"), seq: 42, at: AT, duplicate: false },
    value: {},
  },
  error: {
    type: "error",
    error: { code: "invalid_args", message: "bad topic", retryable: false },
    fatal: false,
    ref: { subscriptionId: id("sub") },
  },
  pong: { type: "pong", nonce: 1 },
} as const;

type Key = string | number;

/** Paths of every required field present in `value`, following the schema node. */
export function requiredPaths(node: Node, value: unknown, at: readonly Key[] = []): Key[][] {
  switch (node.kind) {
    case "object": {
      if (!isPlainObject(value)) return [];
      const out: Key[][] = [];
      for (const [key, child] of Object.entries(node.fields)) {
        if (!Object.hasOwn(value, key)) continue;
        if (child.kind !== "optional") out.push([...at, key]);
        out.push(...requiredPaths(child, value[key], [...at, key]));
      }
      return out;
    }
    case "optional":
    case "refine":
      return requiredPaths(node.inner, value, at);
    case "nullable":
      return value === null ? [] : requiredPaths(node.inner, value, at);
    case "tagged": {
      const tag = isPlainObject(value) ? value[node.tag] : undefined;
      const variant = typeof tag === "string" ? node.variants[tag] : undefined;
      return variant === undefined ? [] : requiredPaths(variant, value, at);
    }
    case "oneOf": {
      const variant = node.variants.find((candidateNode) => decodeNode(candidateNode, value).ok);
      return variant === undefined ? [] : requiredPaths(variant, value, at);
    }
    case "array":
      return Array.isArray(value) && value.length > 0 ? requiredPaths(node.item, value[0], [...at, 0]) : [];
    default:
      return [];
  }
}

/** A deep copy of `value` without the field at `path`. */
export function without(value: unknown, path: readonly Key[]): unknown {
  const copy: unknown = structuredClone(value);
  let parent: unknown = copy;
  for (const key of path.slice(0, -1))
    parent = isPlainObject(parent) || Array.isArray(parent) ? Reflect.get(parent, key) : undefined;
  const last = path.at(-1);
  if (last !== undefined && (isPlainObject(parent) || Array.isArray(parent))) Reflect.deleteProperty(parent, last);
  return copy;
}

/** One invalid fixture per required field: `[path, fixture]`. */
export const invalidFixtures = (node: Node, valid: unknown): [string, unknown][] =>
  requiredPaths(node, valid).map((path) => [path.join("."), without(valid, path)]);
