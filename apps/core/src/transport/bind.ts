import path from "node:path";

export type Endpoint = "owner" | "helper";
type BindCode =
  | "unsafe_path"
  | "path_too_long"
  | "bind_not_authorized"
  | "endpoint_collision"
  | "bind_failed"
  | "unsupported_peer_check";

/** Startup callers receive codes only: underlying exceptions may contain sensitive paths. */
export class BindError extends Error {
  readonly code: BindCode;
  constructor(code: BindCode) {
    super(code);
    this.code = code;
    this.name = "BindError";
  }
}

export interface Entry {
  readonly kind: "directory" | "socket" | "other" | "symlink";
  readonly uid: number;
  readonly mode: number;
  readonly dev: number;
  readonly ino: number;
}

export interface Listener {
  close(): void;
}

/** Native I/O is a boundary; tests exercise policy with a deterministic filesystem. */
export interface BindIO {
  entry(file: string): Entry | undefined;
  mkdir(directory: string): void;
  unlink(file: string): void;
  chmod(file: string, mode: number): void;
  restrictive<T>(body: () => T): T;
  listen(file: string): Listener;
}

/** C6 supplies this capability only while holding this instance's singleton lease. */
export interface BindAuthority {
  owns(file: string): boolean;
  /** Must establish both app ownership and endpoint death, not merely a failed connect. */
  stale(file: string, entry: Entry): Promise<boolean>;
}

function same(a: Entry | undefined, b: Entry): boolean {
  return a?.dev === b.dev && a.ino === b.ino && a.kind === b.kind;
}

function protectedEntry(entry: Entry | undefined, uid: number, kind: Entry["kind"], mode: number): Entry {
  if (entry?.kind !== kind || entry.uid !== uid || (entry.mode & 0o7777) !== mode) throw new BindError("unsafe_path");
  return entry;
}

/** Reject every symlink component, including ancestors outside the app-owned directory chain. */
export function checkAncestors(io: Pick<BindIO, "entry">, root: string): void {
  let parent = path.dirname(root);
  for (;;) {
    if (io.entry(parent)?.kind !== "directory") throw new BindError("unsafe_path");
    const next = path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
}

export function endpointPath(root: string, endpoint: Endpoint): string {
  if (!path.isAbsolute(root) || path.normalize(root) !== root || root.includes("\0"))
    throw new BindError("unsafe_path");
  const file = path.join(root, "run", endpoint === "owner" ? "core.sock" : "lanes.sock");
  if (Buffer.byteLength(file, "utf8") >= 104) throw new BindError("path_too_long");
  return file;
}

/** No await between final identity validation and binding. Never repairs unsafe existing entries. */
export async function bindEndpoint(options: {
  readonly root: string;
  readonly endpoint: Endpoint;
  readonly uid: number;
  readonly io: BindIO;
  readonly authority: BindAuthority;
}): Promise<Listener & { readonly file: string }> {
  const { root, endpoint, uid, io, authority } = options;
  const file = endpointPath(root, endpoint);
  const run = path.dirname(file);
  if (!authority.owns(file)) throw new BindError("bind_not_authorized");
  checkAncestors(io, root);
  for (const directory of [root, run]) {
    if (io.entry(directory) === undefined) io.mkdir(directory);
    protectedEntry(io.entry(directory), uid, "directory", 0o700);
  }
  const rootIdentity = io.entry(root);
  const runIdentity = io.entry(run);
  if (!rootIdentity || !runIdentity) throw new BindError("unsafe_path");
  const recheck = () => {
    checkAncestors(io, root);
    if (!same(io.entry(root), rootIdentity) || !same(io.entry(run), runIdentity)) throw new BindError("unsafe_path");
    protectedEntry(io.entry(root), uid, "directory", 0o700);
    protectedEntry(io.entry(run), uid, "directory", 0o700);
    if (!authority.owns(file)) throw new BindError("bind_not_authorized");
  };
  const existing = io.entry(file);
  if (existing !== undefined) {
    if (existing.kind !== "socket" || existing.uid !== uid || (existing.mode & 0o7777) !== 0o600)
      throw new BindError("endpoint_collision");
    if (!(await authority.stale(file, existing))) throw new BindError("endpoint_collision");
    recheck();
    if (!same(io.entry(file), existing)) throw new BindError("endpoint_collision");
    io.unlink(file);
  }
  recheck();
  let listener: Listener;
  try {
    listener = io.restrictive(() => io.listen(file));
  } catch {
    throw new BindError("bind_failed");
  }
  let bound: Entry;
  try {
    const created = io.entry(file);
    if (created?.kind !== "socket" || created.uid !== uid) throw new BindError("unsafe_path");
    io.chmod(file, 0o600);
    bound = protectedEntry(io.entry(file), uid, "socket", 0o600);
    if (!same(bound, created)) throw new BindError("unsafe_path");
    recheck();
  } catch {
    listener.close();
    throw new BindError("unsafe_path");
  }
  let closed = false;
  return {
    file,
    close() {
      if (closed) return;
      closed = true;
      listener.close();
      // A replacement endpoint belongs to someone else. Leave it intact.
      if (same(io.entry(root), rootIdentity) && same(io.entry(run), runIdentity) && same(io.entry(file), bound))
        io.unlink(file);
    },
  };
}
