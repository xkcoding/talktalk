// The filesystem reads the normalizer needs (design.md D3, D4): real paths and file contents of the
// worktree, read by the core outside the sandbox; nothing is ever executed.
import { readFileSync, realpathSync, statSync } from "node:fs";

export interface FsPort {
  /** Real path of an existing path, or `undefined` if it does not exist. Throws on other errors. */
  realpath(path: string): string | undefined;
  /** Contents of a readable regular file, or `undefined`. */
  readFile(path: string): Uint8Array | undefined;
}

export interface NormalizeContext {
  /** Canonical worktree of the mandate (programs inside it are interpreters). */
  readonly worktree: string;
  readonly fs: FsPort;
}

const code = (error: unknown): unknown => (error instanceof Error ? Reflect.get(error, "code") : undefined);

export const nodeFs: FsPort = {
  realpath(path) {
    try {
      return realpathSync(path);
    } catch (error) {
      if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return undefined;
      throw error;
    }
  },
  readFile(path) {
    try {
      return statSync(path).isFile() ? readFileSync(path) : undefined;
    } catch {
      return undefined;
    }
  },
};

/**
 * Canonical absolute path (design.md D3): segment by segment, every existing prefix is replaced by its
 * real path before the next segment, so `..` after a symlink leaves the link's target, as the kernel
 * does. The part below the deepest existing directory is appended as written (a file not created yet).
 */
export function canonical(path: string, cwd: string, fs: FsPort): string {
  const absolute = path.startsWith("/") ? path : `${cwd}/${path}`;
  let current = "/";
  let exists = true;
  for (const segment of absolute.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      current = current.slice(0, current.lastIndexOf("/")) || "/";
      continue;
    }
    const next = current === "/" ? `/${segment}` : `${current}/${segment}`;
    const real: string | undefined = exists ? fs.realpath(next) : undefined;
    exists = real !== undefined;
    current = real ?? next;
  }
  return current;
}

/** The absolute path as written, `.` and `..` folded lexically (no symlink resolution). */
export function lexical(path: string, cwd: string): string {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/**
 * Both names of a path (round 2 N4): as written and canonical. A link named `.env` pointing at
 * `data/secret` must still be classified as `.env`, and its target as the target.
 */
export function bothPaths(path: string, cwd: string, fs: FsPort): string[] {
  const written = lexical(path, cwd);
  const real = canonical(path, cwd, fs);
  return written === real ? [real] : [written, real];
}
