# ADR 0004 — Optional sccache for local Rust builds

- **Status:** Proposed — the owner approved the goal on 2026-12-12; this record awaits sign-off
- **Date:** 2026-12-12
- **Deciders:** the owner (sign-off), Claude (lead)
- **Serves:** vision P8 (quality by mechanism: gates cheap enough to run constantly); ADR 0003 §2.5, §2.6
- **Evidence:** §6 (measurements on this machine), sccache 0.21.0 docs (`docs/Configuration.md`,
  `docs/Rust.md`, `docs/Architecture.md` in mozilla/sccache), Seatbelt probes described in §5

## 1. Context

Parallel agent lanes are separate git worktrees. Each has its own `target/` and compiles every
Rust dependency of the Tauri shell (`apps/shell/src-tauri`) from scratch: 1.6–2.8 GB and several
minutes per cold build, once per lane, and again when the coordinator verifies the lane with
`bun run check`. The crates are the same in every worktree (one `Cargo.lock`, one pinned
toolchain), so most of that work is repeated. The owner installed sccache 0.21.0 (Homebrew).

## 2. Decision

sccache is an **optional local accelerator**. Nothing requires it; nothing breaks without it.

- Not in `.cargo/config.toml` (`build.rustc-wrapper` would fail every cargo call on a machine,
  runner or sandbox without a working sccache).
- One helper, `scripts/lib/sccache.ts`, decides when the Rust gates run (`scripts/check`,
  `scripts/gate` → `scripts/lib/run-gate.ts`). It adds `RUSTC_WRAPPER=<path of sccache>` to
  `cargo clippy` and `cargo nextest` only when all of these hold:
  1. `TT_NO_SCCACHE` is not `1`;
  2. the caller set neither `RUSTC_WRAPPER` (an empty value counts) nor `CARGO_BUILD_RUSTC_WRAPPER`;
  3. `CI` is not `true`;
  4. `CODEX_SANDBOX` is unset (§5);
  5. `sccache` is on the gate's `PATH`;
  6. a probe, `sccache rustc -vV` with the final environment (the first call cargo makes through a
     wrapper), exits 0 within 20 s.
- With the wrapper it also sets, unless the caller already did: `SCCACHE_CLIENT_SIDE=1` (§5),
  `SCCACHE_CACHE_SIZE=10G` (§4), `SCCACHE_BASEDIRS=<worktree real path>` and
  `SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS=CARGO_MANIFEST_DIR,CARGO_MANIFEST_PATH` (cache keys do not
  depend on which worktree built the crate), and `SCCACHE_ALLOW_INCREMENTAL=1` when
  `CARGO_INCREMENTAL=1` (sccache otherwise refuses to run).
- The `rust` row of the gate table ends with `sccache on (<path>)` or `sccache off: <reason>`.
- `cargo fmt`, `cargo deny` and `cargo shear` do not compile and are not wrapped. Commands outside
  the gate (`cargo build`, `tauri dev`, the CI `tauri build`) are not wrapped either.

## 3. Scope

- **In scope:** local development and agent lanes on the owner's machine, through the gate.
- **CI unchanged.** The macOS job already restores `~/.cargo` and `target/` with
  `Swatinem/rust-cache`, keyed by `Cargo.lock`, which is the CI equivalent of a warm cache.
  sccache there would need another third-party action pinned by SHA (`mozilla-actions/sccache-action`)
  and the GitHub Actions cache backend, a second cache of the same crates competing for the
  repository's Actions cache quota. That is not trivially beneficial, so it is not done. The helper is
  off when `CI=true`, so a runner image that happens to ship sccache does not change CI behaviour.

## 4. Fallback, disk budget, disabling

- **Fallback:** any failed condition in §2 leaves cargo's environment untouched: plain rustc, the
  same as before this ADR. A probe failure is reported in the table, never as a gate failure.
- **Disk:** one shared local cache, `~/Library/Caches/Mozilla.sccache` (sccache's macOS default),
  capped at `SCCACHE_CACHE_SIZE=10G` (sccache evicts least recently used entries above it). The
  size is read when the server starts; a server the owner started earlier keeps its own setting.
  The cache replaces repeated work, not `target/`: each worktree still has its own `target/`
  (§6 has the sizes), so delete lane targets when lanes end.
- **Disable:** `TT_NO_SCCACHE=1` for one run, or set `RUSTC_WRAPPER` yourself. Remove sccache
  entirely with `sccache --stop-server`, `brew uninstall sccache` and deleting the cache directory.
  How-to: `docs/dev/README.md` ("Optional: sccache for Rust builds").

## 5. Sandboxed lanes

Codex lanes run in Codex's workspace-write Seatbelt sandbox: writes only to their worktree, the
main repository's `.git` and their temp directory, and no network. Codex's restricted network
policy adds AF_UNIX and loopback rules only when they are configured (Codex sources via DeepWiki).
The talktalk lane profile (`apps/core/src/lanes/profile/render.ts`) allows only its own proxy port
and `tt.sock`.

Probes on this machine, with a scratch Seatbelt profile of that shape (deny default, file writes
only under the lane directory, no `network*` rules) and a lane-local `TMPDIR`:

| Probe | Result |
|---|---|
| plain `cargo build` | builds |
| `RUSTC_WRAPPER=sccache cargo build`, no server running | **fails**: `sccache rustc -vV` exit 2, `Operation not permitted` |
| same, owner's server running outside the sandbox (TCP 127.0.0.1:4226) | **fails** the same way (connect denied) |
| same, with `SCCACHE_DIR` and `SCCACHE_SERVER_UDS` inside the lane | **fails** (socket bind denied) |
| same, profile additionally allowing unix sockets under the lane directory | builds through a lane-local server |
| `sccache --show-stats` in the sandbox, no server | exits 0 with zero counters (useless as a probe) |
| `sccache --start-server` when a server already runs | exits 2 (`Address in use`) (useless as a probe) |

So a hard-wired wrapper would break every sandboxed lane build, and the probe must be a real
compiler call. Decision:

- **Sandboxed lanes fall back to plain rustc** automatically: the probe fails in them, and
  `CODEX_SANDBOX` (set by Codex for sandboxed commands) skips the probe outright.
- **No cache is shared across a sandbox boundary.** A lane that could reach the owner's server
  would (a) in sccache's default server-side mode have rustc, and so proc macros, run by the
  unsandboxed server, and (b) be able to store crafted artifacts that the owner's unsandboxed
  builds later link and run. That is a sandbox escape, which is why the `CODEX_SANDBOX` guard
  exists even though the probe already fails today, and why the gate uses
  `SCCACHE_CLIENT_SIDE=1`: the compiler runs in the cargo-spawned client process, and the server
  only stores and serves cache entries.
- **Rejected for now: a shared lane cache.** One `SCCACHE_DIR` under the main repository's `.git`
  (writable by every lane) with a lane-local `SCCACHE_SERVER_UDS` would need the lane sandbox to
  allow unix sockets, which is configured outside this repository (Codex, the dispatch plugin),
  and lanes could poison each other's cache. Revisit with an ADR amendment if sandboxed lanes'
  own build time becomes the bottleneck; the owner's cache stays separate from any lane cache.

What this buys today: unsandboxed builds share one cache, i.e. the owner's checkouts, Claude Code
worktree lanes, and the coordinator's `bun run check` in each lane worktree when it verifies a
lane.

## 6. Measurements

2026-12-12, Apple Silicon Mac, Rust 1.100.1, sccache 0.21.0. Command: `scripts/check --group=rust`,
the Rust part of `bun run check` (`cargo fmt --check`, `cargo clippy --workspace --all-targets
--locked`, `cargo nextest run --profile ci`, `cargo deny check`, `cargo shear`), each run in a
fresh `git worktree` of the same commit at a different path, with no `target/`. Crate sources
were already downloaded in `~/.cargo`. One run each; other agent lanes were active on the machine,
so treat the times as indicative.

| Run | sccache | Wall time | Hits / cacheable compiles | `target/` |
|---|---|---|---|---|
| A, baseline | off (`TT_NO_SCCACHE=1`) | 327 s | n/a | 1.6 GB |
| B, empty cache (fills it) | on | 386 s | 0 / 488 (0 %) | 1.6 GB |
| C, warm cache, another worktree path | on | 239 s | 488 / 488 (100 %) | 1.5 GB |

- The cache took 264 MB (zstd) for the whole workspace.
- Saving with a warm cache: 88 s (27 %) per cold worktree. The rest is work sccache cannot
  cache: 73 non-cacheable calls (42 `bin` crate types, i.e. build scripts and binaries, 20 proc
  macros, 1 incremental crate, i.e. the shell, and 10 calls without a single input or output directory,
  most likely build scripts probing rustc), the build scripts' runs, linking,
  and the non-compiling `fmt`, `deny` and `shear` steps.
- Filling an empty cache added 59 s (run B against run A). That cost recurs only for crates whose
  inputs change (a `Cargo.lock` or toolchain bump).
- Run C hit every entry written by run B from another worktree path, so
  `SCCACHE_BASEDIRS` removes the worktree path from the cache keys as intended.

## 7. Risks

- **Cache correctness.** sccache keys Rust crates by their source, flags, dependencies and
  tracked environment; known gaps (`docs/Rust.md`): proc macros that read files rustc does not
  list in dep-info, native code linked by a proc macro, and, with `SCCACHE_BASEDIRS`, a crate that
  embeds `env!("OUT_DIR")` as a value gets the path of the worktree that first built it.
  Mitigations: workspace crates (the shell, the only crate with `tauri::generate_context!`) build
  incrementally in the dev profile and are never cached; release builds are not wrapped; the
  rule-out path is `cargo clean` plus `TT_NO_SCCACHE=1` (`docs/dev/README.md`). CI never uses
  sccache, so a cache-only defect cannot pass CI.
- **Disk.** 10 GB cap on a machine that ran at 6–7 GB free during this work; lower it with
  `SCCACHE_CACHE_SIZE` before starting the server if needed.
- **Probe cost.** Measured at 1.2 s with the server already running and 3.1 s when the probe starts
  it, once per gate run that includes the Rust gates (the 88 s in §6 is net of it). It does not
  run when the Rust gates are skipped. In an incremental rebuild with a warm `target/`, the probe
  can cost more than sccache saves.
- **Version drift.** Homebrew may upgrade sccache; the variables used here are documented
  settings. A broken upgrade shows as a probe failure (fallback) or a gate failure that
  `TT_NO_SCCACHE=1` confirms.

## 8. Alternatives considered

- **Shared `CARGO_TARGET_DIR` for all worktrees:** cargo's build-directory lock serialises
  parallel lanes, and branches overwrite each other's workspace artifacts.
- **`build.rustc-wrapper` in `.cargo/config.toml`:** fails wherever sccache is missing or cannot
  start (§5).
- **sccache in CI:** §3.
