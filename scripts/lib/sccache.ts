// Optional sccache for the gate's cargo commands (ADR 0004). Never required: whenever sccache is
// absent, disabled, or cannot work here (e.g. a sandbox that denies its IPC), cargo runs plain rustc.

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

const off = (reason: string): SccacheDecision => ({ env: {}, note: `sccache off: ${reason}` });

/**
 * Whether the gate's cargo commands run through sccache, and with which variables. Pure apart from
 * the injected `which`/`probe`. `root` is the checkout's real path (stripped from cache keys).
 */
export function sccacheDecision(env: Env, root: string, deps: SccacheDeps): SccacheDecision {
  if (env["TT_NO_SCCACHE"] === "1") return off("TT_NO_SCCACHE=1");
  if (env["RUSTC_WRAPPER"] !== undefined || env["CARGO_BUILD_RUSTC_WRAPPER"] !== undefined) {
    return off("the caller set RUSTC_WRAPPER");
  }
  if (env["CI"] === "true") return off("CI");
  // A Codex sandbox: never share a cache across the sandbox boundary (ADR 0004 §5).
  if (env["CODEX_SANDBOX"] !== undefined) return off("inside a Codex sandbox");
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
  };
  // sccache refuses CARGO_INCREMENTAL=1 unless told to pass incremental crates through uncached.
  if (env["CARGO_INCREMENTAL"] === "1") vars["SCCACHE_ALLOW_INCREMENTAL"] = env["SCCACHE_ALLOW_INCREMENTAL"] ?? "1";
  if (!deps.probe(sccache, { ...env, ...vars })) return off("unusable here (probe failed), plain rustc");
  return { env: vars, note: `sccache on (${sccache})` };
}

const PROBE_TIMEOUT_MS = 20_000;

/** The real probe: starts the server if needed and fails where sccache cannot run (sandboxes). */
export function probeSccache(cwd: string): SccacheDeps["probe"] {
  return (sccache, env) => {
    const result = Bun.spawnSync([sccache, "rustc", "-vV"], {
      cwd,
      env: { ...env },
      stdout: "ignore",
      stderr: "ignore",
      timeout: PROBE_TIMEOUT_MS,
    });
    return result.exitCode === 0;
  };
}
