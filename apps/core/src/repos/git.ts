import { lstatSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fields } from "@talktalk/protocol";

import { pinned } from "../dispatch/git-identity.ts";
import { run } from "../dispatch/git.ts";
import { readRegular } from "../dispatch/regular-file.ts";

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

export async function readGit(repo: string, args: string[], limit: number, execute = run) {
  const { GIT_DIR: dir } = pinned(repo);
  const head = resolveHead(dir);
  using scratch = mkdtempDisposableSync(join(tmpdir(), "repos-git-"));
  mkdirSync(join(scratch.path, "refs"));
  writeFileSync(join(scratch.path, "HEAD"), head + "\n");
  // Keep cwd, HEAD, refs and config in an empty private directory. Only objects
  // come from the project. No includes, promisor remotes or command drivers.
  const result = await execute(
    scratch.path,
    ["/usr/bin/git", "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", ...args],
    {
      PATH: "/usr/bin:/bin",
      GIT_DIR: scratch.path,
      GIT_COMMON_DIR: scratch.path,
      GIT_OBJECT_DIRECTORY: join(dir, "objects"),
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_ALLOW_PROTOCOL: "",
    },
    undefined,
    5000,
    limit,
  );
  if (!result.ok) throw Error("Git discovery failed");
  return result.bytes;
}
