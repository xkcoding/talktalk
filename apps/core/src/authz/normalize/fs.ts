// The filesystem queries the normalizer needs (design.md D3, D4), run by the core outside the sandbox;
// nothing is ever executed. Round 5 F1: classification uses only real paths and file types (lstat /
// stat, no content); `readFile` is used only for the content digest of a bound `<runner> <file>`
// script, and refuses files larger than MAX_DIGEST_BYTES.
import { lstatSync, readFileSync, realpathSync, statSync, type Stats } from "node:fs";

export type FileType = "file" | "dir" | "symlink" | "fifo" | "socket" | "char" | "block" | "other";

/** The largest file the digest reads; a larger one has no digest (owner). */
export const MAX_DIGEST_BYTES = 8 * 1024 * 1024;

export interface FsPort {
  /** Real path of an existing path, or `undefined` if it does not exist. Throws on other errors. */
  realpath(path: string): string | undefined;
  /** Type of the path itself (a symlink is `symlink`), or `undefined` if it does not exist. */
  lstat(path: string): FileType | undefined;
  /** Type of what the path resolves to, or `undefined` if it does not exist. */
  stat(path: string): FileType | undefined;
  /** Contents of a readable regular file of at most MAX_DIGEST_BYTES, or `undefined`. Digest only. */
  readFile(path: string): Uint8Array | undefined;
}

export interface NormalizeContext {
  /** Canonical worktree of the mandate (programs inside it are interpreters). */
  readonly worktree: string;
  readonly fs: FsPort;
  /**
   * The effective environment the agent's commands run with, as the lane host sets it (round 5 F5,
   * F7): PATH resolves bare program names, and variables outside the allowlist (env.ts) send the
   * action to the owner. Required, so a caller cannot forget it.
   */
  readonly env: Readonly<Record<string, string>>;
  /** The lane's configured home directory: HOME must resolve to exactly this (round 6 N2). */
  readonly home: string;
}

const code = (error: unknown): unknown => (error instanceof Error ? Reflect.get(error, "code") : undefined);

function typeOf(stats: Stats): FileType {
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "dir";
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isFIFO()) return "fifo";
  if (stats.isSocket()) return "socket";
  if (stats.isCharacterDevice()) return "char";
  return stats.isBlockDevice() ? "block" : "other";
}

const typed = (read: () => Stats): FileType | undefined => {
  try {
    return typeOf(read());
  } catch {
    return undefined;
  }
};

export const nodeFs: FsPort = {
  realpath(path) {
    try {
      return realpathSync(path);
    } catch (error) {
      if (code(error) === "ENOENT" || code(error) === "ENOTDIR") return undefined;
      throw error;
    }
  },
  lstat: (path) => typed(() => lstatSync(path)),
  stat: (path) => typed(() => statSync(path)),
  readFile(path) {
    try {
      const stats = statSync(path);
      return stats.isFile() && stats.size <= MAX_DIGEST_BYTES ? readFileSync(path) : undefined;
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
