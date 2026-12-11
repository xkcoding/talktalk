import { dlopen, FFIType } from "bun:ffi";
// Artifact snapshots (design D6 consumer contract, spec "Artifacts cross as immutable snapshots").
// The lane names a path inside its worktree; the unsandboxed lane host must read exactly a file of
// that tree and nothing a symlink, rename or hard link could substitute. It walks the path by
// descriptor from the worktree root: `openat(dirfd, component, O_NOFOLLOW | O_DIRECTORY)` for each
// directory and `openat(dirfd, name, O_NOFOLLOW | O_NONBLOCK)` for the file, so no component is
// ever a followed symlink and no path string is resolved again. The final descriptor must be a
// regular file with one link within the cap; its bytes, read through it, go to
// `<artifactDir>/<sha256>` (denied to every lane).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface Snapshot {
  /** `<artifactDir>/<sha256>`: written by the lane host, unreachable from the lane. */
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
}

export type SnapshotResult =
  | { readonly ok: true; readonly snapshot: Snapshot }
  | {
      readonly ok: false;
      readonly reason: "path_outside_worktree" | "not_regular_file" | "not_single_link" | "too_large";
    };

export interface SnapshotOptions {
  /** The worktree root (a real path). */
  readonly worktree: string;
  readonly artifactDir: string;
  readonly maxBytes: number;
  /** Tests: called after directory component `depth` (1-based) is open, before the next one. */
  readonly onComponent?: (depth: number) => void;
}

const DARWIN = process.platform === "darwin";
const O_NOFOLLOW = fs.constants.O_NOFOLLOW;
const O_DIRECTORY = fs.constants.O_DIRECTORY;
const O_NONBLOCK = fs.constants.O_NONBLOCK;
const O_CLOEXEC = DARWIN ? 0x100_0000 : 0o200_0000;

/** `openat(2)` from libc; called with three fixed arguments only (no O_CREAT, so no variadic mode). */
let openatFn: ((dirfd: number, name: Uint8Array, flags: number) => number) | undefined;
function openat(dirfd: number, name: string, flags: number): number {
  if (openatFn === undefined) {
    const lib = dlopen(DARWIN ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
      openat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    });
    openatFn = (fd, bytes, mode) => lib.symbols.openat(fd, bytes, mode);
  }
  return openatFn(dirfd, Buffer.from(`${name}\0`), flags);
}

/** Opens `relative` under `root` component by component; -1 on any symlink, missing entry or odd name. */
function walk(root: string, relative: string, onComponent?: (depth: number) => void): number {
  const parts = relative.split("/").filter((part) => part !== "");
  if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) return -1;
  let dir = fs.openSync(root, fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    for (const [index, part] of parts.slice(0, -1).entries()) {
      const next = openat(dir, part, fs.constants.O_RDONLY | O_NOFOLLOW | O_DIRECTORY | O_CLOEXEC);
      if (next < 0) return -1;
      fs.closeSync(dir);
      dir = next;
      onComponent?.(index + 1);
    }
    return openat(dir, parts.at(-1) ?? "", fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  } finally {
    fs.closeSync(dir);
  }
}

export function snapshotArtifact(relative: string, options: SnapshotOptions): SnapshotResult {
  const fd = walk(options.worktree, relative, options.onComponent);
  if (fd < 0) return { ok: false, reason: "path_outside_worktree" };
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) return { ok: false, reason: "not_regular_file" };
    if (opened.nlink !== 1) return { ok: false, reason: "not_single_link" };
    if (opened.size > options.maxBytes) return { ok: false, reason: "too_large" };
    const bytes = Buffer.alloc(options.maxBytes + 1);
    let length = 0;
    for (let read = -1; read !== 0 && length <= options.maxBytes; length += read)
      read = fs.readSync(fd, bytes, length, options.maxBytes + 1 - length, length);
    if (length > options.maxBytes) return { ok: false, reason: "too_large" };
    const content = bytes.subarray(0, length);
    const sha256 = createHash("sha256").update(content).digest("hex");
    const file = path.join(options.artifactDir, sha256);
    fs.mkdirSync(options.artifactDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, content, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    return { ok: true, snapshot: { file, sha256, bytes: length } };
  } finally {
    fs.closeSync(fd);
  }
}
