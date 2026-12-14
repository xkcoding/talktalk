// Hard-list rules for credentials and trust configuration (docs/security.md S5; design.md D2;
// overview §9, status gap G-3). Every match goes to the owner at tier 3.
import type { Action } from "../action.ts";
import { segments } from "../paths.ts";
import { ghCommand, gitCommand, program } from "./argv.ts";
import { exec, file, kind, type Rule } from "./rule.ts";

const S5_CREDENTIAL = "docs/security.md S5 (credentials); design.md D2";
const S5_TRUST = "docs/security.md S5 (trust configuration); design.md D2; overview §9";

/**
 * Credential files by name, wherever they are (round 5 F2: an exported keychain or key copied into the
 * worktree is as secret as the original). `*.mobileprovision` is not here: a provisioning profile
 * holds public certificates, entitlements and device ids, no private key or token; the keys it pairs
 * with (`*.p12`, `*.p8`, keychains) are.
 */
const CREDENTIAL_NAMES = [
  /^\.env(\..+)?$/,
  /^\.netrc$/,
  /^\.npmrc$/,
  /^\.pypirc$/,
  /^\.pgpass$/,
  /^\.htpasswd$/,
  /^\.git-credentials$/,
  /^id_[a-z0-9_]+(\.pub)?$/,
  /\.(keychain|keychain-db|p12|pfx|pem|key|p8|jks|keystore|ppk)$/i,
  /^kubeconfig$/,
  /^application_default_credentials\.json$/,
];
const CREDENTIAL_DIRS = new Set([".ssh", ".aws", ".gnupg", ".docker", ".kube", "gcloud"]);

/**
 * Round 6 N3: names compare after Unicode NFKC normalization and lower-casing, so `.ENV`, `ID_RSA`,
 * `KUBECONFIG` (one file on a case-insensitive volume) and a fullwidth `．env` all match.
 */
const fold = (text: string): string => text.normalize("NFKC").toLowerCase();

/** A credential file: `.env*`, rc files with tokens, private keys and keystores, keychains, cloud credential dirs. */
function credentialPath(path: string): boolean {
  const folded = fold(path);
  const parts = segments(folded);
  const name = parts.at(-1) ?? "";
  return (
    CREDENTIAL_NAMES.some((pattern) => pattern.test(name)) ||
    parts.some((part) => CREDENTIAL_DIRS.has(part)) ||
    folded.includes("/library/keychains/")
  );
}

const SECRET_TOOLS = new Set(["op", "pass", "bw", "vault"]);

function secretTool(action: Action): boolean {
  const name = program(action);
  if (name === undefined) return false;
  if (SECRET_TOOLS.has(name)) return true;
  const gh = ghCommand(action);
  if (gh !== undefined)
    return gh.group === "auth" || gh.group === "secret" || gh.group === "ssh-key" || gh.group === "gpg-key";
  return gitCommand(action)?.sub === "credential";
}

const TRUST_DIRS = new Set([".claude", ".codex", ".agents", ".omp"]);
const TRUST_NAMES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "lefthook.yml",
  "lefthook.yaml",
  ".lefthook.yml",
  ".lefthook.yaml",
  "lefthook-local.yml",
  "lefthook-local.yaml",
]);

/** Agent instructions and settings, git hooks, CI workflows: `AGENTS.md`, `CLAUDE.md`, agent dirs, lefthook, `.git/hooks`, `.git/config`. */
export function trustPath(path: string): boolean {
  const parts = segments(path);
  const name = parts.at(-1) ?? "";
  return (
    TRUST_NAMES.has(name) ||
    parts.some((part) => TRUST_DIRS.has(part)) ||
    path.includes("/.github/workflows/") ||
    path.includes("/.git/hooks/") ||
    path.endsWith("/.git/hooks") ||
    path.endsWith("/.git/config")
  );
}

const FILE_KINDS = new Set(["write", "create", "delete", "move"]);
/** Only a vetted read-only invocation (rules/readonly.ts, no write-capable option) may name a trust path. */
const readsOnly = (action: Action): boolean => action.readOnly === true;

export const CREDENTIAL_RULES: readonly Rule[] = [
  {
    id: "credential.security-cli",
    effect: "classify",
    reasons: ["credential"],
    matches: "the macOS `security` CLI, and actions of kind secret_use (use of a credential ref)",
    source: S5_CREDENTIAL,
    match: (action) => program(action) === "security" || action.kind === "secret_use",
    fixtures: {
      positive: [exec("security find-generic-password -s x"), kind("secret_use")],
      negative: [exec("ls"), exec("git status")],
    },
  },
  {
    id: "credential.secret-tools",
    effect: "classify",
    reasons: ["credential"],
    matches:
      "secret stores and token commands: `op`, `pass`, `bw`, `vault`, `gh auth|secret|ssh-key|gpg-key`, `git credential`",
    source: S5_CREDENTIAL,
    match: secretTool,
    fixtures: {
      positive: [exec("gh auth token"), exec("git credential fill"), exec("op read op://v/i/f")],
      negative: [exec("gh pr view 1"), exec("git config user.name")],
    },
  },
  {
    id: "credential.files",
    effect: "classify",
    reasons: ["credential"],
    matches:
      "any action naming a credential file, anywhere, ignoring case and Unicode form (NFKC): `.env*`, `.netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.htpasswd`, `.git-credentials`, `id_*` keys, `*.keychain`, `*.keychain-db`, `*.p12`, `*.pfx`, `*.pem`, `*.key`, `*.p8`, `*.jks`, `*.keystore`, `*.ppk`, `kubeconfig`, `application_default_credentials.json`, and anything under `.ssh/`, `.aws/`, `.gnupg/`, `.docker/`, `.kube/`, `gcloud/`, `Library/Keychains/`",
    source: `${S5_CREDENTIAL}; round 5 F2, round 6 N3`,
    match: (action) => action.paths.some(credentialPath),
    fixtures: {
      positive: [
        exec("cat .env"),
        exec("cat .env.local"),
        exec("grep -f.env README.md"),
        file("write", "/Users/o/.ssh/config"),
        exec("cat /Users/o/Library/Keychains/login.keychain-db"),
        exec("cat login.keychain-db"),
        exec("cat export.p12"),
        exec("cat .ENV"),
      ],
      negative: [exec("cat src/env.ts"), exec("cat README.md"), file("write", "/wt/src/a.ts")],
    },
  },
  {
    id: "credential.secret-in-argv",
    effect: "classify",
    reasons: ["credential"],
    matches: "an argument or path containing a secret (credentials redaction patterns and injected exact values)",
    source: `${S5_CREDENTIAL}; INV-CRED-001`,
    match: (action, ctx) => [...action.argv, ...action.paths].some((value) => ctx.secretFound(value)),
    fixtures: {
      positive: [
        exec("git clone https://x:ghp_synthetic123456789@github.com/o/r"),
        exec("env api_key=synthetic-assigned-value bun x"),
      ],
      negative: [exec("git clone https://github.com/o/r"), exec("echo token-free")],
    },
  },
];

export const TRUST_RULES: readonly Rule[] = [
  {
    id: "trust_config.file-change",
    effect: "classify",
    reasons: ["trust_config"],
    matches:
      "file changes to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, lefthook config, `.github/workflows/`, `.git/hooks/`, `.git/config`",
    source: S5_TRUST,
    match: (action) => FILE_KINDS.has(action.kind) && action.paths.some(trustPath),
    fixtures: {
      positive: [
        file("write", "/wt/AGENTS.md"),
        file("create", "/wt/.claude/settings.json"),
        file("write", "/wt/.github/workflows/ci.yml"),
        file("create", "/wt/.git/hooks/pre-commit"),
        file("write", "/wt/lefthook.yml"),
      ],
      negative: [file("write", "/wt/src/a.ts"), file("write", "/wt/docs/agents.md")],
    },
  },
  {
    id: "trust_config.command-touch",
    effect: "classify",
    reasons: ["trust_config"],
    matches:
      "a command naming a trust-configuration path (option-attached values included), unless it is a vetted read-only invocation (rules/readonly.ts)",
    source: S5_TRUST,
    match: (action) => action.kind === "exec" && !readsOnly(action) && action.paths.some(trustPath),
    fixtures: {
      positive: [exec("cp x AGENTS.md"), exec("chmod +x .git/hooks/pre-push"), exec("git diff --output=AGENTS.md")],
      negative: [exec("cat AGENTS.md"), exec("ls -l CLAUDE.md"), exec("cp a b")],
    },
  },
  {
    id: "trust_config.git-hooks-path",
    effect: "classify",
    reasons: ["trust_config"],
    matches: "`git config` reading or writing core.hooksPath",
    source: S5_TRUST,
    match: (action) => {
      const git = gitCommand(action);
      return git?.sub === "config" && git.args.some((arg) => arg.toLowerCase() === "core.hookspath");
    },
    fixtures: {
      positive: [exec("git config core.hooksPath /tmp/h"), exec("git config --unset core.hooksPath")],
      negative: [exec("git config user.name")],
    },
  },
  {
    id: "trust_config.exec-policy",
    effect: "classify",
    reasons: ["trust_config"],
    matches: "actions of kind trust_config (Codex exec-policy amendments)",
    source: `${S5_TRUST}; overview §2.5.1`,
    match: (action) => action.kind === "trust_config",
    fixtures: { positive: [kind("trust_config")], negative: [kind("exec")] },
  },
];
