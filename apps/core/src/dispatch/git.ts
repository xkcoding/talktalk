import { tmpdir } from "node:os";
import { basename, isAbsolute } from "node:path";
import type { ReadableStreamDefaultReader } from "node:stream/web";

import { systemPorts } from "../kernel/ports.ts";
import {
  configOverrides,
  gitInvocation,
  commonDirectory,
  GitConfigRefused,
  verifyRemoval,
  checkedIndex,
  gitOperation,
  pinned,
  type GitRoot,
} from "./git-identity.ts";

export class GitOutputLimit extends Error {}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, remaining: number, overflow: () => void) {
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return Buffer.concat(chunks);
    remaining -= chunk.value.byteLength;
    if (remaining < 0) {
      overflow();
      return Buffer.alloc(0);
    }
    chunks.push(chunk.value);
  }
}

const gitProgram = "/usr/bin/git";
function baseEnvironment() {
  return {
    LANG: "C",
    TMPDIR: tmpdir(),
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
}
const forcedConfig = {
  "core.sshCommand": "/usr/bin/ssh",
  "core.fsmonitor": "false",
  "core.hooksPath": "/dev/null",
  "core.askPass": "",
  "core.editor": "false",
  "sequence.editor": "false",
  "core.pager": "cat",
  "credential.helper": "",
  "commit.gpgSign": "false",
  "tag.gpgSign": "false",
  "push.gpgSign": "false",
  "log.showSignature": "false",
  "gpg.program": "/usr/bin/false",
  "gpg.openpgp.program": "/usr/bin/false",
  "gpg.x509.program": "/usr/bin/false",
  "gpg.ssh.program": "/usr/bin/false",
  "gpg.ssh.defaultKeyCommand": "/usr/bin/false",
  "submodule.recurse": "false",
  "maintenance.auto": "false",
  "gc.auto": "0",
};
const callerKeys = new Set([
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_ALLOW_PROTOCOL",
  "GIT_LITERAL_PATHSPECS",
  "GIT_ATTR_NOSYSTEM",
  "GIT_EDITOR",
  "GIT_PAGER",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_DATE",
]);
export class GitEnvRefused extends Error {
  override name = "GitEnvRefused";
}
function gitEnvironment(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {
    ...baseEnvironment(),
    PATH: "/usr/bin:/bin",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "https:ssh:file",
  };
  const entries = Object.entries(forcedConfig);
  env["GIT_CONFIG_COUNT"] = String(entries.length);
  for (const [i, [key, value]] of entries.entries()) {
    env["GIT_CONFIG_KEY_" + i] = key;
    env["GIT_CONFIG_VALUE_" + i] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (callerKeys.has(key)) env[key] = value;
    else if (!Object.hasOwn(env, key) || env[key] !== value)
      throw new GitEnvRefused("Git environment variable refused: " + key);
  }
  return env;
}
export class GitUnavailable extends Error {}
const capabilities = new Map<string, boolean>();
// Keep the first probe bounded and synchronous: the caller's deadline must be
// armed before run returns, and there is no yield after the final identity check.
export function requireLazyFetchSwitch(program: string) {
  let supported = capabilities.get(program);
  if (supported === undefined) {
    try {
      supported = Bun.spawnSync([program, "--no-lazy-fetch", "version"], {
        cwd: "/",
        env: gitEnvironment(),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        timeout: 5000,
        killSignal: "SIGKILL",
      }).success;
    } catch {
      supported = false;
    }
    capabilities.set(program, supported);
  }
  if (!supported) throw new GitUnavailable("Git must support --no-lazy-fetch");
}

export async function run(
  cwd: string,
  cmd: string[],
  extra: Record<string, string> = {},
  input?: Uint8Array,
  timeoutMs = 30000,
  maxBytes = Infinity,
  beforeSpawn?: () => void,
) {
  if (basename(cmd[0] ?? "").toLowerCase() === "git") {
    const env = gitEnvironment(extra);
    const invocation = gitInvocation(cwd, cmd, env);
    requireLazyFetchSwitch(gitProgram);
    let common = invocation.common;
    if (invocation.candidate) {
      // --git-common-dir performs setup and follows includes. --resolve-git-dir
      // validates one explicit path from outside the repo without loading config.
      const probe = await execute(
        "/",
        [gitProgram, "rev-parse", "--resolve-git-dir", invocation.candidate],
        gitEnvironment(),
        undefined,
        Math.min(5000, timeoutMs),
        maxBytes,
      );
      if (probe.interrupted) return probe;
      const dir = probe.bytes.toString().replace(/\n$/, "");
      if (!probe.ok || !isAbsolute(dir) || /[\r\n]/.test(dir)) throw new GitConfigRefused("config");
      env["GIT_DIR"] = dir;
      common = commonDirectory(dir);
      // clone creates a new common directory for its destination.
      if (invocation.command !== "clone") env["GIT_COMMON_DIR"] = common;
    }
    const flags = common ? await configOverrides(common, (file) => listOverrides(file, timeoutMs, maxBytes)) : [];
    if (!flags) return { ok: false, interrupted: true, bytes: Buffer.alloc(0), output: "" };
    const args = [gitProgram, ...flags, ...invocation.args];
    // C12 checks repository keys, including includes. Exclude command scope so
    // our own forced gpg.*.program entries cannot trigger its refusal.
    const listing = ["config", "--includes", "--name-only", "-z", "--list"];
    if (invocation.common && listing.every((arg, i) => args.at(i - listing.length) === arg)) args.push("--local");
    beforeSpawn?.();
    return execute(invocation.cwd, args, env, input, timeoutMs, maxBytes);
  }
  const path = extra["PATH"] ?? process.env["PATH"] ?? "";
  // An empty PATH is itself a lookup in cwd.
  const PATH = path.split(":").filter(isAbsolute).join(":") || "/dev/null";
  return execute(cwd, cmd, { ...baseEnvironment(), ...extra, PATH }, input, timeoutMs, maxBytes);
}

async function execute(
  cwd: string,
  cmd: string[],
  env: Record<string, string | undefined>,
  input: Uint8Array | undefined,
  timeoutMs: number,
  maxBytes: number,
) {
  const r = Bun.spawn(cmd, {
    cwd,
    detached: true,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    env,
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = r.stdout.getReader(),
    stderr = r.stderr.getReader();
  const deadline = Promise.withResolvers<null>();
  // The direct child can exit first while a helper still owns both pipes.
  // Include the drains in the deadline and never wait for EOF after it.
  const cancel = systemPorts().scheduler.after(timeoutMs, () => deadline.resolve(null));
  try {
    let exceeded = false;
    const overflow = () => {
      exceeded = true;
      deadline.resolve(null);
    };
    const finished = Promise.all([
      r.exited,
      drain(stdout, maxBytes, overflow),
      drain(stderr, maxBytes, overflow),
    ] as const);
    const result = await Promise.race([finished, deadline.promise]);
    if (result && !exceeded && !r.signalCode) {
      const [exitCode, bytes, errors] = result;
      return { ok: exitCode === 0, bytes, output: bytes.toString() + errors.toString() };
    }
    try {
      if (r.pid > 1) process.kill(-r.pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
      // macOS can deny the group signal as the group exits. Stop the
      // child directly without masking a timeout or output limit.
      if (error.code === "EPERM") r.kill("SIGKILL");
      else if (error.code !== "ESRCH") throw error;
    } finally {
      void stdout.cancel();
      void stderr.cancel();
    }
    if (exceeded) throw new GitOutputLimit("Git output limit exceeded");
    return { ok: false, interrupted: true, bytes: Buffer.alloc(0), output: "" };
  } finally {
    cancel();
  }
}

const options = [
  "git",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "core.commitGraph=false",
  "-c",
  "core.multiPackIndex=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.allow=never",
  "-c",
  "protocol.https.allow=always",
  "-c",
  "protocol.ssh.allow=always",
  "-c",
  "protocol.file.allow=always",
  "-c",
  "submodule.recurse=false",
  "-c",
  "maintenance.auto=false",
];

// Refusals reach task progress and audit. Subsections are untrusted text.
const refusedKeys: readonly [RegExp, string][] = [
  [/^hook\./, "hook.<name>.*"],
  // Both dispatch and verify use -c, which splits at the first equals sign.
  [/^filter\..*=.*\./s, "filter.<driver>.*"],
  [/^include\.path$/, "include.path"],
  [/^includeif\..*\.path$/s, "includeIf.<condition>.path"],
  [/^extensions\.partialclone$/, "extensions.partialclone"],
  [/^extensions\.worktreeconfig$/, "extensions.worktreeconfig"],
  [/^remote\..*\.promisor$/s, "remote.<name>.promisor"],
  [/^remote\..*\.uploadpack$/s, "remote.<name>.uploadpack"],
  [/^remote\..*\.receivepack$/s, "remote.<name>.receivepack"],
  [/^remote\..*\.vcs$/s, "remote.<name>.vcs"],
  [/^credential\..*\.helper$/s, "credential.<url>.helper"],
  [/^core\.gitproxy$/, "core.gitproxy"],
  [/^core\.alternaterefscommand$/, "core.alternaterefscommand"],
  [/^merge\..*\.driver$/s, "merge.<driver>.driver"],
  [/^diff\.external$/, "diff.external"],
  [/^diff\..*\.command$/s, "diff.<driver>.command"],
  [/^diff\..*\.textconv$/s, "diff.<driver>.textconv"],
];

// Inspect only the common file. Even repository discovery can follow includes.
async function listOverrides(file: string, timeoutMs: number, maxBytes: number) {
  const result = await execute(
    "/",
    [gitProgram, "config", "--file", file, "--no-includes", "--name-only", "--list", "-z"],
    gitEnvironment(),
    undefined,
    Math.min(5000, timeoutMs),
    maxBytes,
  );
  if (result.interrupted) return null;
  if (!result.ok) throw new Error("Cannot inspect Git configuration");
  const flags: string[] = [];
  for (const key of result.bytes.toString().split("\0")) {
    const refused = refusedKeys.find(([pattern]) => pattern.test(key));
    if (refused) throw new GitConfigRefused(refused[1]);
    // Keep case-sensitive driver names intact.
    if (/^filter\..*\.(clean|smudge|process|required)$/s.test(key))
      flags.push("-c", key + (key.endsWith(".required") ? "=false" : "="));
  }
  return flags;
}

export const tryGit = gitOperation(invokeGit);
async function invokeGit(
  root: GitRoot,
  args: string[],
  env?: Record<string, string>,
  input?: Uint8Array,
  maxBytes?: number,
) {
  const identity = pinned(root);
  const index = ["status", "ls-files", "add", "checkout", "update-index", "write-tree"].includes(args[0] ?? "")
    ? { GIT_INDEX_FILE: checkedIndex(identity.GIT_DIR, env?.["GIT_INDEX_FILE"]) }
    : {};
  const checkout = args[0] === "worktree" && args[1] === "add";
  const result = await run(
    identity.GIT_WORK_TREE,
    [...options, ...args],
    { ...env, ...identity, ...index, GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "https:ssh:file" },
    input,
    checkout ? 90000 : args[0] === "fetch" ? 30000 : 5000,
    maxBytes,
    () => {
      pinned(root);
      if (index.GIT_INDEX_FILE) checkedIndex(identity.GIT_DIR, index.GIT_INDEX_FILE);
      if (args[0] === "worktree" && args[1] === "remove") {
        const path = args.at(-1);
        if (!path) throw new Error("Missing worktree path");
        verifyRemoval(identity.GIT_COMMON_DIR, path);
      }
    },
  );
  if (result.interrupted && !checkout) throw new Error("Git command interrupted");
  return result;
}

export async function git(
  root: GitRoot,
  args: string[],
  env?: Record<string, string>,
  input?: Uint8Array,
  maxBytes?: number,
) {
  const result = await tryGit(root, args, env, input, maxBytes);
  if (!result.ok) throw new Error("Git command failed: " + args[0]);
  return result.bytes;
}
