import { tmpdir } from "node:os";
import type { ReadableStreamDefaultReader } from "node:stream/web";

import { systemPorts } from "../kernel/ports.ts";
import { verifyRemoval, checkedIndex, gitOperation, pinned, type GitRoot } from "./git-identity.ts";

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
function gitEnvironment() {
  return { ...baseEnvironment(), PATH: "/usr/bin:/bin", GIT_NO_LAZY_FETCH: "1" };
}
export class GitUnavailable extends Error {}
const capabilities = new Map<string, Promise<boolean>>();
export async function requireLazyFetchSwitch(program: string) {
  let supported = capabilities.get(program);
  if (!supported) {
    supported = execute("/", [program, "--no-lazy-fetch", "version"], gitEnvironment(), undefined, 5000, 8192).then(
      (result) => result.ok,
      () => false,
    );
    capabilities.set(program, supported);
  }
  if (!(await supported)) throw new GitUnavailable("Git must support --no-lazy-fetch");
}

export async function run(
  cwd: string,
  cmd: string[],
  extra: Record<string, string> = {},
  input?: Uint8Array,
  timeoutMs = 30000,
  maxBytes = Infinity,
) {
  if (cmd[0] === "git") await requireLazyFetchSwitch(gitProgram);
  return execute(cwd, cmd, { ...baseEnvironment(), PATH: process.env["PATH"], ...extra }, input, timeoutMs, maxBytes);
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

// Only the trusted repository may define drivers. Disable every configured driver
// before commands which can consult lane-controlled attributes, including status.
async function overrides(root: GitRoot) {
  const env = pinned(root);
  const result = await run(env.GIT_WORK_TREE, [...options, "config", "--includes", "--name-only", "--list", "-z"], env);
  if (!result.ok) throw new Error("Cannot inspect Git configuration");
  const flags: string[] = [];
  for (const key of result.bytes.toString().split("\0")) {
    if (key === "extensions.worktreeconfig") throw new Error("Worktree configuration unsupported");
    if (/^filter\..+\.(clean|smudge|process|required)$/.test(key))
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
  const flags = ["status", "worktree", "checkout", "add", "ls-files", "fetch"].includes(args[0] ?? "")
    ? await overrides(root)
    : [];
  const identity = pinned(root);
  const index = ["status", "ls-files", "add", "checkout", "update-index", "write-tree"].includes(args[0] ?? "")
    ? { GIT_INDEX_FILE: checkedIndex(identity.GIT_DIR, env?.["GIT_INDEX_FILE"]) }
    : {};
  if (args[0] === "worktree" && args[1] === "remove") {
    const path = args.at(-1);
    if (!path) throw new Error("Missing worktree path");
    verifyRemoval(identity.GIT_COMMON_DIR, path);
  }
  const checkout = args[0] === "worktree" && args[1] === "add";
  const result = await run(
    identity.GIT_WORK_TREE,
    [...options, ...flags, ...args],
    { ...env, ...identity, ...index, GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "https:ssh:file" },
    input,
    checkout ? 90000 : args[0] === "fetch" ? 30000 : 5000,
    maxBytes,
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
