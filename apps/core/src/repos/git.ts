import { lstatSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fields } from "@talktalk/protocol";

import { pinned } from "../dispatch/git-identity.ts";
import { readRegular } from "../dispatch/regular-file.ts";
import { systemPorts } from "../kernel/ports.ts";

function readRef(path: string, max = 8192) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > max) throw Error("Invalid Git reference");
  return readRegular(path, stat).toString().trimEnd();
}

// pinned() has already rejected links and special files in refs and object storage.
// Resolve only direct refs below refs/. Never hand a repository-supplied path to Git.
function resolveHead(dir: string) {
  let ref = "HEAD";
  for (let depth = 0; depth < 5; depth++) {
    let value = readRef(join(dir, ref));
    if (value === undefined && ref !== "HEAD") {
      const packed = readRef(join(dir, "packed-refs"), 16 * 1024 * 1024);
      value = packed
        ?.split("\n")
        .find((line) => line.slice(40) === " " + ref)
        ?.slice(0, 40);
    }
    if (value && fields.sha.decode(value).ok) return value;
    if (!value?.startsWith("ref: refs/")) break;
    ref = value.slice(5);
    if (ref.split("/").some((part) => !part || part.startsWith(".")) || /[\0\r\n]/.test(ref)) break;
  }
  throw Error("Unresolved HEAD");
}

export async function readGit(repo: string, args: string[], limit: number, consume?: (chunk: Uint8Array) => void) {
  const { GIT_DIR: dir } = pinned(repo);
  const head = resolveHead(dir);
  const scratch = mkdtempDisposableSync(join(tmpdir(), "repos-git-"));
  try {
    mkdirSync(join(scratch.path, "refs"));
    writeFileSync(join(scratch.path, "HEAD"), head + "\n");
    return await runGit(scratch.path, join(dir, "objects"), args, limit, consume);
  } finally {
    scratch.remove();
  }
}

async function runGit(
  gitDir: string,
  objects: string,
  args: string[],
  limit: number,
  consume?: (chunk: Uint8Array) => void,
) {
  // Keep cwd, HEAD, refs and config in an empty private directory. Only objects
  // come from the project. No includes, promisor remotes or command drivers.
  const child = Bun.spawn(["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", ...args], {
    cwd: gitDir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    detached: true,
    timeout: 5000,
    killSignal: "SIGKILL",
    env: {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_DIR: gitDir,
      GIT_COMMON_DIR: gitDir,
      GIT_OBJECT_DIRECTORY: objects,
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ALLOW_PROTOCOL: "",
    },
  });
  const output = child.stdout.getReader();
  async function read() {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const part = await output.read();
      if (part.done) return Buffer.concat(chunks);
      bytes += part.value.byteLength;
      if (bytes > limit) throw Error("Git output limit");
      if (consume) consume(part.value);
      else chunks.push(part.value);
    }
  }
  // A helper may retain stdout after its parent exits. Bound the entire drain.
  const deadline = Promise.withResolvers<never>();
  const cancel = systemPorts().scheduler.after(5000, () => deadline.reject(Error("Git discovery timeout")));
  try {
    const [status, bytes] = await Promise.race([Promise.all([child.exited, read()]), deadline.promise]);
    if (status !== 0 || child.signalCode) throw Error("Git discovery failed");
    return bytes;
  } catch (error) {
    try {
      if (child.pid > 1) process.kill(-child.pid, "SIGKILL");
    } catch {
      if (child.exitCode === null) child.kill("SIGKILL");
    } finally {
      void output.cancel().catch(() => {});
    }
    throw error;
  } finally {
    cancel();
  }
}
