// Optional sccache for the gate's cargo commands (ADR 0004). Never required: whenever sccache is
// absent, disabled, or cannot work here (e.g. a sandbox that denies its IPC), cargo runs plain rustc.
import { mkdirSync } from "node:fs";
import path from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

export interface SccacheDeps {
  /** Absolute path of `sccache` on the gate's PATH, or null. */
  readonly which: (command: string) => string | null;
  /** True when `sccache rustc -vV` succeeds with this environment: the exact first call cargo makes. */
  readonly probe: (sccache: string, env: Env) => boolean;
}

export interface SccacheDecision {
  /** Variables to add to cargo's environment (empty when off). */
  readonly env: Readonly<Record<string, string>>;
  /** One line for the gate summary. */
  readonly note: string;
}

/** Local disk budget when the gate starts the sccache server (ADR 0004 §4). */
export const CACHE_SIZE = "10G";

/**
 * The caller's `SCCACHE_*` variables the gate accepts: local-cache and logging settings only. Any
 * other one (a remote backend such as SCCACHE_BUCKET or SCCACHE_REDIS_ENDPOINT, a config file,
 * a multi-level chain, or a variable newer than sccache 0.21) turns sccache off (ADR 0004 §4).
 * SCCACHE_SERVER_UDS/PORT are accepted because the gate replaces them with its own server.
 */
const LOCAL_SETTINGS = new Set([
  "SCCACHE_DIR",
  "SCCACHE_CACHE_SIZE",
  "SCCACHE_LOCAL_RW_MODE",
  "SCCACHE_CACHE_ZSTD_LEVEL",
  "SCCACHE_BASEDIRS",
  "SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS",
  "SCCACHE_CLIENT_SIDE",
  "SCCACHE_ALLOW_INCREMENTAL",
  "SCCACHE_DIRECT",
  "SCCACHE_RECACHE",
  "SCCACHE_NO_CACHE",
  "SCCACHE_IDLE_TIMEOUT",
  "SCCACHE_IGNORE_SERVER_IO_ERROR",
  "SCCACHE_LOG",
  "SCCACHE_LOG_MILLIS",
  "SCCACHE_ERROR_LOG",
  "SCCACHE_SERVER_UDS",
  "SCCACHE_SERVER_PORT",
]);

/** The gate's own sccache server: a unix socket in a directory only this user can write. */
export const serverSocket = (home: string): string => path.join(home, "Library/Caches/talktalk/sccache.sock");

const off = (reason: string): SccacheDecision => ({ env: {}, note: `sccache off: ${reason}` });

/**
 * Whether the gate's cargo commands run through sccache, and with which variables. Pure apart from
 * the injected `which`/`probe`. `root` is the checkout's real path (stripped from cache keys).
 */
export function sccacheDecision(env: Env, root: string, deps: SccacheDeps): SccacheDecision {
  const optOut = env["TT_NO_SCCACHE"];
  if (optOut !== undefined && optOut !== "") return off(`TT_NO_SCCACHE=${optOut}`);
  if (env["RUSTC_WRAPPER"] !== undefined || env["CARGO_BUILD_RUSTC_WRAPPER"] !== undefined) {
    return off("the caller set RUSTC_WRAPPER");
  }
  if (env["CI"] === "true") return off("CI");
  // A Codex sandbox: never share a cache across the sandbox boundary (ADR 0004 §5).
  if (env["CODEX_SANDBOX"] !== undefined) return off("inside a Codex sandbox");
  const foreign = Object.keys(env)
    .filter((name) => name.startsWith("SCCACHE_") && env[name] !== undefined && !LOCAL_SETTINGS.has(name))
    .toSorted();
  if (foreign.length > 0) return off(`${foreign.join(", ")} set (the gate uses a local cache only)`);
  const home = env["HOME"];
  if (home === undefined || home === "") return off("no HOME for the server socket");
  const sccache = deps.which("sccache");
  if (sccache === null) return off("not on PATH");
  const vars: Record<string, string> = {
    RUSTC_WRAPPER: sccache,
    // The compile runs in the cargo-spawned client, not in a shared daemon (ADR 0004 §5).
    SCCACHE_CLIENT_SIDE: env["SCCACHE_CLIENT_SIDE"] ?? "1",
    SCCACHE_CACHE_SIZE: env["SCCACHE_CACHE_SIZE"] ?? CACHE_SIZE,
    // Worktrees share hits for crates whose keys contain target/ paths (build-script OUT_DIR).
    SCCACHE_BASEDIRS: env["SCCACHE_BASEDIRS"] ?? root,
    SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS:
      env["SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS"] ?? "CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH",
    // Local disk only (ADR 0004 §4): skip the user's sccache config file (it may name a remote
    // backend), and use the gate's own server, which only the gate starts, never one another
    // process started with other settings.
    SCCACHE_CONF: "/dev/null",
    SCCACHE_SERVER_UDS: serverSocket(home),
    // If the server dies mid-run, the client restarts it or compiles locally instead of failing.
    SCCACHE_IGNORE_SERVER_IO_ERROR: "1",
  };
  // sccache refuses CARGO_INCREMENTAL=1 unless told to pass incremental crates through uncached.
  if (env["CARGO_INCREMENTAL"] === "1") vars["SCCACHE_ALLOW_INCREMENTAL"] = env["SCCACHE_ALLOW_INCREMENTAL"] ?? "1";
  // The probe must reach a real server: with the fallback on it would always "succeed" locally.
  let usable: boolean;
  try {
    usable = deps.probe(sccache, { ...env, ...vars, SCCACHE_IGNORE_SERVER_IO_ERROR: "0" });
  } catch {
    usable = false;
  }
  if (!usable) return off("unusable here (probe failed), plain rustc");
  return { env: vars, note: `sccache on (${sccache})` };
}

const PROBE_TIMEOUT_MS = 20_000;

/** What the probe reads from a finished child (a subset of Bun's SyncSubprocess). */
export interface ProbeRun {
  readonly exitCode: number | null;
  readonly exitedDueToTimeout?: boolean | undefined;
  readonly signalCode?: string | number | null | undefined;
}

/** Runs the probe command; may throw (e.g. ENOENT). Injectable for tests. */
export type ProbeSpawn = (argv: string[], options: { cwd: string; env: Env; timeout: number }) => ProbeRun;

const bunSpawn: ProbeSpawn = (argv, { cwd, env, timeout }) =>
  Bun.spawnSync(argv, { cwd, env: { ...env }, stdout: "ignore", stderr: "ignore", timeout });

/** The real probe: starts the server if needed and fails where sccache cannot run (sandboxes). */
export function probeSccache(cwd: string, spawn: ProbeSpawn = bunSpawn): SccacheDeps["probe"] {
  return (sccache, env) => {
    try {
      const socket = env["SCCACHE_SERVER_UDS"];
      if (socket !== undefined) mkdirSync(path.dirname(socket), { recursive: true, mode: 0o700 });
      const result = spawn([sccache, "rustc", "-vV"], { cwd, env, timeout: PROBE_TIMEOUT_MS });
      return result.exitCode === 0 && result.exitedDueToTimeout !== true && result.signalCode == null;
    } catch {
      // e.g. ENOENT when sccache vanished between `which` and the spawn.
      return false;
    }
  };
}
