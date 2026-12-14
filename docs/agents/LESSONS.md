# Lessons

Format: **Rule** / **Why** / **Evidence** / **Seen**.
Promotion: a lesson seen 3 times is promoted — first into an automated check, otherwise into a governance file. Promotion is the user's decision.
Agents MAY append to **Candidates** only.
Review: every candidate carries **Review by**, 30 days after its first evidence date. On that date it is either promoted (the user's decision) or deleted; a candidate with new evidence since gets a new date 30 days out instead. Git history keeps deleted entries.
Cap: at most 25 candidates. Before appending one beyond the cap, delete an expired candidate first; if none has expired, raise it with the user instead of appending. The list held 31 when this rule was added; until reviews bring it under 25 (first review dates 2027-01-08), every new candidate needs the user's agreement.
Why: rules accumulate far faster than they are removed (Anthropic, *The political economy of multi-agent governance*, 2026-12-09); sunset dates and a cap keep the list small enough to be read. Owner decision 2026-12-14.

## Promoted

_None yet._

## Candidates

- **Rule:** Before sending synthetic keystrokes, confirm the target window is frontmost and focused.
  **Why:** Keystrokes go to whichever app and window holds focus.
  **Evidence:** 2026-12-09, exploring the Mowen app: text landed in Chrome and in another input field.
  **Seen:** 2
  **Review by:** 2027-01-08
- **Rule:** When registering a model, always set its context length.
  **Why:** A missing value falls back to a tiny default budget; group chats then fail.
  **Evidence:** 2026-12-09, MiniMax-M4 failed in a Mowen group chat.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Confirm the openspec version before running it (2.3.0, 1.12.0, and 1.3.0 coexist on this machine).
  **Why:** A different shell PATH may pick an old version.
  **Evidence:** 2026-12-09, agent-spec research.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Before relying on ACP `session/request_permission`, check which tools the agent's permission gate covers.
  **Why:** omp 18.16 does not gate new-file writes; only bash, edit, delete, move.
  **Evidence:** 2026-12-09, spike S1 (`spikes/s1-core-runtime/REPORT.md` §4).
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Sign Bun-compiled binaries with hardened runtime plus at least `com.apple.security.cs.allow-jit`.
  **Why:** Without it, startup crashes with `SharedArrayBuffer is not defined`.
  **Evidence:** 2026-12-09, spike S1 negative control.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Check `xcode-select -p` before planning Instruments / `xctrace` measurements.
  **Why:** This machine has only the Command Line Tools; `xctrace` requires Xcode.
  **Evidence:** 2026-12-09, spike S2.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Judge performance criteria relative to a native baseline measured the same way, not against absolute thresholds.
  **Why:** Native Core Animation also shows 0–3 frames over 16.7 ms per run under the same probe.
  **Evidence:** 2026-12-09, spike S2 calibration.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Pass `env` explicitly to `Bun.spawn` / `Bun.spawnSync` when the child must see changes to `process.env`.
  **Why:** Without `env`, Bun 1.4 children inherit the environment the process started with (real HOME, scrubbed credentials come back); `child_process` and `Bun.$` do use `process.env`.
  **Evidence:** 2026-12-09, test isolation preload (`packages/testkit/src/isolation/spawn-guard.ts`).
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Write `bun --cwd=<dir> run <script>` (with `=`) or set the process cwd; never `bun --cwd <dir> run …`.
  **Why:** With a space, Bun 1.4 prints its usage and exits 0, so a gate step passes without running anything.
  **Evidence:** 2026-12-09, `bun run check` reported the shell build green in 0.1 s.
  **Seen:** 1
  **Review by:** 2027-01-08
- **Rule:** Run Rust commands through rustup's proxies (`~/.cargo/bin` first on PATH).
  **Why:** Homebrew's `cargo`/`rustc` come earlier on this machine's PATH and ignore `rust-toolchain.toml` (Tauri 2.13 needs rustc ≥ 1.92; Homebrew has 1.91).
  **Evidence:** 2026-12-09, dev skeleton (`cargo build`, `cargo install`).
  **Seen:** 1
  **Review by:** 2027-01-08

- **Candidate (2026-12-09, spike S3b):** Filter `sfltool dumpbtm` output and BTM/launchd log queries to talktalk's own labels before printing or saving them. Why: they list every app's background items, which is other apps' data (N1). Evidence: S3b briefly printed other apps' item names from a broad log query. Seen: 1. **Review by:** 2027-01-08
- **Candidate (2026-12-09, spike S3b):** Do not rewrite the LaunchAgent plist on every launch or update; write it only when its bytes change. Why: a new or touched plist makes macOS recheck and post a "can run in the background" notification for every changed binary. Evidence: spikes/s3-core-packaging/REPORT.md §10. Seen: 1. **Review by:** 2027-01-08
- **Candidate (2026-12-10, spike S4):** Quote paths that contain spaces in every command an agent or harness builds (for example the control dir under `~/Library/Application Support/`). Why: unquoted, the shell splits the path and the command acts on the wrong file or fails. Evidence: spikes/s4-sandboxed-codex/REPORT.md ("Proposed edits", LESSONS candidates). Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, spike S4):** Write only real paths (symlinks resolved, e.g. `/private/tmp`, the Homebrew Cellar path of `codex`) in Seatbelt (SBPL) profiles. Why: Seatbelt matches the resolved path, so a rule written with a symlinked path silently never matches. Evidence: spikes/s4-sandboxed-codex/REPORT.md ("Recommended lane profile ... real paths only"; finding 6, pin the codex real path). Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, spike S4):** Register the waiter for a notification before sending the request that triggers it (e.g. wait for `turn/completed` before sending `turn/interrupt`). Why: the notification can arrive before the waiter exists and is then missed. Evidence: spikes/s4-sandboxed-codex/REPORT.md (finding 2, interrupt ordering). Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, spike S4):** Never call Codex `config/read` in a harness that logs wire messages. Why: the reply carries the owner's full effective config (MCP server commands, hook commands, account details) into the log. Evidence: spikes/s4-sandboxed-codex/REPORT.md ("Proposed edits", LESSONS candidates; evidence had to be redacted). Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, PR #2 CI):** Before committing test fixtures, run `git status --ignored -- <fixtures dir>` and make sure every fixture is tracked. Why: the root `.gitignore` has `*.log`, so `scripts/baseline/fixtures/herdr-server.log` stayed local; tests passed locally and failed on CI (ENOENT). Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, PR #4):** Never decide on a gate result through a pipe: `scripts/check | grep … | tail` exits 0 even when the gate fails. Capture the gate's own exit code (`scripts/check > log; echo $?`) before committing or pushing. Why: the lead pushed with three red steps because the pipe swallowed the failure. Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, step 06 batch 1.1):** Run an adversarial cross-review by a different model before opening a change's PR, and verify each finding against the source before rework. Why: C1 and C2 passed `check:fast` and their own acceptance suites, yet review found 16 real defects (stuck outbox rows, a fail-open send gate, a secret persisted in audit, answers delivered to the wrong request); several were mutations the existing tests survived. Evidence: PR #8, PR #9 descriptions. Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, step 06 batch 1.1):** Run `bun run ratchet` and `committed --config committed.toml origin/main..HEAD` before reporting a lane done; `check:fast` runs neither. Why: C3 reported done with 11 new knip findings, and C2/C3 carried commit bodies over 100 chars that only CI caught. Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, step 06 batch 1.1):** Never merge `main` into a PR branch; committed.toml disallows merge commits. Update a PR branch by rebasing and `--force-with-lease`, with the owner's consent for the force-push. Why: PR #8 failed "Commit messages" after a merge from main. Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-10, step 06 batch 1.1):** Git hooks are opt-in here: run `bun run hooks:install` once per clone so lane worktrees get commit-msg / pre-commit / pre-push. Why: `.git/hooks` was empty, so no local commit had ever been checked; only CI caught bad messages. Seen: 1. **Review by:** 2027-01-09
- **Candidate (2026-12-11, step 06 batch 1.2):** Treat downloading or running any executable from the network (a CLI binary, an npm package's native binary) like a downloaded script under N5: ask the owner first. Why: the C8 lane fetched and ran a pinned codex binary to check the app-server schema without asking; the owner accepted it once and asked to be asked next time. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, PR #20 CI):** For a Seatbelt stand-in of a real program, copy a plain `arm64`/`x86_64` binary you control (e.g. the running Bun executable), not a system binary. Why: Apple Silicon `/bin/bash` has only an `arm64e` slice, and macOS 15 refuses to run an `arm64e` binary not signed by Apple, so the probe produced no result on the macos-15 runner while passing on macOS 26. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, C7):** `bun:ffi` `dlopen` cannot call variadic C functions; a padded fixed-argument binding of one proves nothing. Call variadic functions only with no variadic arguments, or propose an ADR for a native bridge. Why: padded `sandbox_check` bindings returned 1 for every path. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, PR #17):** Commit pixel baselines only from the CI runner's `shell-baselines` artifact (manual CI run with `shell-baselines: true`), never generated locally. Why: 23 approval-card baselines captured on macOS 26 differed by ~2% from the pinned macos-15 runner. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, PR #19):** Check CI on `main` pushes too, not only on pull requests. Why: `dorny/paths-filter` git-fetches on push and manual runs, which failed under `persist-credentials: false`; every push to `main` had failed since 2026-12-10 while PR checks stayed green. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, step 06 batch 1.2):** When a shell command passes a message that contains backticks (for example a lane prompt), quote it with single quotes or a heredoc. Why: inside double quotes the shell ran `` `ask` `` as a command and silently dropped the word from a correction sent to a lane. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, step 06 C7):** In Bun socket handlers, settle a promise before calling `socket.end()`. Why: `end()` runs the `close` handler synchronously, so a promise that `close` also settles resolves with the close value first. Evidence: lane proxy test returned an empty echo on every run until the order was swapped. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, step 06 C7):** Do not use `fs.watch` as the event a test awaits on macOS under `bun test`. Why: appends by another process did not fire it, so the test hung until its timeout. Use a protocol event instead (a stand-in listener, an endpoint event). Evidence: C7 restart test, 15 of 20 runs timed out. Seen: 1. **Review by:** 2027-01-10
- **Candidate (2026-12-11, step 06 C7):** Remove or chmod Unix socket files with `Bun.file(path).delete()` or rm(1), not `node:fs`, in code that tests run. Why: Bun's `fs.realpathSync` on a socket fails with EOPNOTSUPP, and the test isolation's fs guard realpaths every written path, so `fs.rmSync(socket)` throws in tests. Seen: 1. **Review by:** 2027-01-10
