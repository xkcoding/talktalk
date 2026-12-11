import { newId } from "@talktalk/protocol";

import type { DispatchAgentOption, DispatchRepoOption, DispatchTemplateOption } from "../../lanes/index.ts";
import type {
  AgentProjectionRow,
  CredentialProjectionRow,
  RepoProjectionRow,
  SettingsProjectionRow,
  TemplateProjectionRow,
} from "../../settings/index.ts";
import { AGENT_ID, DEMO_NOW_ISO, REPO_ID, REPO_ID_2, TEMPLATE_ID, TEMPLATE_ID_2 } from "./fixtures-tasks.ts";

const CRED_IDS = [1, 2, 3, 4].map((n) => newId("cred", { next: () => `01ARZ3NDEKTSV4RRFFQ69G9C0${n}` }));
const CRED_NPM = CRED_IDS[0] ?? newId("cred", { next: () => "01ARZ3NDEKTSV4RRFFQ69G9C01" });

export const DEMO_DISPATCH = {
  repos: [
    {
      id: REPO_ID,
      label: "talktalk",
      checksConfirmed: false,
      defaultChecks: [{ id: "c1", argv: ["bun", "run", "check:fast"], source: "detected", sideEffects: "none" }],
    },
  ] as readonly DispatchRepoOption[],
  changes: ["add-approval-relay", "owner-socket"] as readonly string[],
  agents: [
    {
      id: AGENT_ID,
      label: "Codex",
      state: "ready",
      cliVersion: "0.98.4",
      coverageGaps: ["内置文件检索不经过逐条审批"],
    },
  ] as readonly DispatchAgentOption[],
  templates: [
    {
      id: TEMPLATE_ID,
      repoId: REPO_ID,
      label: "标准变更模板",
      credentialRefs: [{ envName: "NPM_TOKEN", credentialName: "npm · xkcoding" }],
      coverageGaps: [],
    },
  ] as readonly DispatchTemplateOption[],
};

export const DEMO_SETTINGS: SettingsProjectionRow = {
  entity: "settings",
  id: "settings",
  version: 1,
  asOf: DEMO_NOW_ISO,
  path: ["/opt/homebrew/bin", "/usr/local/bin"],
  proxy: { http: "http://127.0.0.1:7890", noProxy: ["localhost", "127.0.0.1"] },
  worktreeRoot: "/Users/owner/worktrees",
  laneRuntime: "/usr/local/bin/worker",
  terminalApp: "Terminal",
  notificationPermission: "authorized",
};

export const DEMO_AGENT_READY: AgentProjectionRow = {
  entity: "agent",
  id: AGENT_ID,
  version: 1,
  asOf: DEMO_NOW_ISO,
  state: "ready",
  since: DEMO_NOW_ISO,
  driver: "codex",
  label: "Codex",
  binaryPath: "/opt/homebrew/bin/codex",
  model: "o4-mini",
  cliVersion: "0.98.4",
  pinnedVersions: ["0.98.x"],
  capabilities: {
    resume: true,
    cancel: true,
    approvalCoverage: ["exec", "write"],
    ownSandbox: true,
    structuredQuestions: true,
    rejectedToolEndsTurn: true,
  },
  coverageGaps: ["内置文件检索不走逐条审批"],
};

export const DEMO_AGENT_UNTESTED: AgentProjectionRow = { ...DEMO_AGENT_READY, state: "untested", cliVersion: "0.99.1" };

const { cliVersion: _detectedVersion, ...AGENT_WITHOUT_VERSION } = DEMO_AGENT_READY;

export const DEMO_AGENT_NOT_INSTALLED: AgentProjectionRow = { ...AGENT_WITHOUT_VERSION, state: "not_installed" };

export const DEMO_REPOS: readonly RepoProjectionRow[] = [
  {
    entity: "repo",
    id: REPO_ID,
    version: 1,
    asOf: DEMO_NOW_ISO,
    path: "/Users/owner/code/talktalk",
    label: "talktalk",
    defaultChecks: [{ id: "c1", argv: ["bun", "run", "check:fast"], source: "detected", sideEffects: "none" }],
    checksConfirmed: true,
  },
  {
    entity: "repo",
    id: REPO_ID_2,
    version: 1,
    asOf: DEMO_NOW_ISO,
    path: "/Users/owner/code/notes-site",
    label: "notes-site",
    defaultChecks: [
      { id: "c1", argv: ["npm", "test"], source: "detected", sideEffects: "none" },
      { id: "c2", argv: ["npm", "run", "lint"], source: "detected", sideEffects: "none" },
    ],
    checksConfirmed: false,
  },
];

function makeTemplate(id: TemplateProjectionRow["id"], repo: RepoProjectionRow): TemplateProjectionRow {
  return {
    entity: "template",
    id,
    version: 3,
    asOf: DEMO_NOW_ISO,
    repoId: repo.id,
    taskKind: "change",
    scope: {
      readPaths: [repo.path],
      writePaths: [`${repo.path}/apps`],
      exec: { allow: [["git", "status"]], deny: [["rm", "-rf"]] },
      prefixAllowlist: [["git", "diff"]],
      network: { hosts: ["registry.npmjs.org"], methods: ["GET"] },
      secrets: [{ credentialId: CRED_NPM, envName: "NPM_TOKEN" }],
    },
    budget: { maxTurns: 40, maxFixRounds: 2, wallClockMs: 1_800_000 },
  };
}

export const DEMO_TEMPLATES: readonly TemplateProjectionRow[] = DEMO_REPOS.map((repo, i) =>
  makeTemplate(i === 0 ? TEMPLATE_ID : TEMPLATE_ID_2, repo),
);

function makeCredential(
  index: number,
  state: CredentialProjectionRow["state"],
  service: string,
  account: string,
): CredentialProjectionRow {
  return {
    entity: "credential",
    id: CRED_IDS[index] ?? CRED_NPM,
    version: 1,
    asOf: DEMO_NOW_ISO,
    state,
    since: DEMO_NOW_ISO,
    service,
    account,
    kind: "token",
    usedBy: [TEMPLATE_ID],
  };
}

export const DEMO_CREDENTIALS: readonly CredentialProjectionRow[] = [
  makeCredential(0, "valid", "npm", "xkcoding"),
  makeCredential(1, "invalid", "sentry", "upload"),
  makeCredential(2, "not_set", "github", "release"),
  makeCredential(3, "checking", "cloudflare", "pages"),
];

export const DEMO_CREDENTIALS_DENIED: readonly CredentialProjectionRow[] = DEMO_CREDENTIALS.map((c) => ({
  ...c,
  state: "keychain_denied",
}));

/** The invalid row is the one the owner re-enters; the valid npm row is the one removed. */
export const DEMO_CREDENTIAL_ENTER_ID = DEMO_CREDENTIALS[1]?.id ?? CRED_NPM;
export const DEMO_CREDENTIAL_REMOVE_ID = CRED_NPM;

export const DEMO_TEMPLATE_NAMES: Readonly<Record<string, string>> = {
  [TEMPLATE_ID]: "talktalk",
  [TEMPLATE_ID_2]: "notes-site",
};

export const DEMO_CRED_OPTIONS = DEMO_CREDENTIALS.map((c) => ({ id: c.id, label: `${c.service} · ${c.account}` }));
