# Task 5.6 — supervised real Codex lane

**Handed off to [C16 task 6.1](../slice1-closed-loop-e2e/tasks.md#6-real-codex-contract-run) by owner decision on 2026-12-14. C16 must satisfy this reviewed plan. The completion instructions for 5.6 below now apply to 6.1. No live run or acceptance recorded.**

The owner delegated execution to the lead. This is the [C11 handoff](../u1-dispatch-lanes/README.md#73-real-agent-run-blocked-on-c12).
The lead reviews the plan and runtime inputs, supervises both attempts, then records the
evidence in [verify.md](verify.md). Return any wider scope to the owner **before** proceeding.
Keep [5.6](tasks.md#5-acceptance-and-gates) open until all three observations pass.

## Entry conditions

Use the [C8 supervision and isolation procedure](../../../apps/core/src/adapters/codex/RUN-PLAN.md).
Its approval covered a different host, checkout and run. Never reuse its approval ID,
attestation, scratch state or launcher as a C12 test. The existing C8 launcher runs only
the adapter contract. The current core entry is a skeleton. The C12 integration test uses
a fake sandbox. Neither supplies a live C11 → C12 run.

**Stop before live execution until wiring is present.** The live commands below specify
the proposed interface for the lead's reviewed supervisor. The entry is absent at this
revision. It must own a separately restartable core, C7 lane host and real C8 session,
use C11 dispatch, outbox, recovery and cancellation, and register
`registerVerification(registry, service.handle)` with the real
[verificationService](../../../apps/core/src/verify/orchestrator.ts), C12 Seatbelt checks
and persistent evidence. Recovery must restore dispatch before verifier recovery.
No synthetic result, fake agent, direct database edits or direct CLI prompt qualifies.
If wiring or the command line differs, stop and review the revised plan.

## Commands

Run from the root of this checkout on macOS. The following checks are offline. They
exercise the relevant contracts without starting a real agent. Require exit zero.

```sh
(
  set -eu
  unset TT_REAL_AGENTS TT_REAL_SANDBOX
  export OPENSPEC_TELEMETRY=0 TT_TEST_SOCKET_ROOT="$PWD"
  export TMPDIR="$PWD/node_modules/.tmp"
  mkdir -p "$TMPDIR"
  git rev-parse HEAD
  test -z "$(git status --porcelain)"
  openspec validate u1-verify-finalize --strict
  bun test apps/core/src/verify/orchestrator.test.ts apps/core/src/verify/evidence.test.ts apps/core/src/dispatch/cancel.test.ts apps/core/src/lanes/restart.test.ts
)
```

For the live run the lead records the exact revision, one fresh run ID, supervisor
SHA-256 and the digest of its reviewed transitive import and profile manifest.
Supply those non-secret values as `TT_U1_REVISION`, `TT_U1_RUN_ID`,
`TT_U1_SUPERVISOR_SHA256` and `TT_U1_MANIFEST_SHA256` in the supervisor terminal.
The manifest pins the two fixture bases, task text, sandbox profiles, tool paths,
Bun, Git, OpenSpec, model, provider, limits, launcher and imported files including
`bun.lock`. Check the installed Codex against the [pinned manifest](../../../apps/core/src/adapters/codex/generator-manifest.json)
(version `0.177.3`, real path and binary SHA-256). Do not install or update anything.

**Lead only, after review and wiring.** One foreground invocation covers A then B.
`--check` must verify the closure, permissions, clean inputs and fresh state offline.
`--run` repeats these checks before spawning any process. Refuse missing pins, CI,
changed files, noncanonical paths, reused run IDs or unavailable isolation. Do not
set the real-agent flag globally.

```sh
(
  set -eu
  umask 077
  test -z "${CI:-}${GITHUB_ACTIONS:-}${TT_REAL_AGENTS:-}"
  test "$(git rev-parse HEAD)" = "${TT_U1_REVISION:?}"
  test -z "$(git status --porcelain)"
  supervisor=apps/core/src/verify/cli/real-lane.ts
  test -f "$supervisor" && test ! -L "$supervisor" || exit 1
  git ls-files --error-unmatch -- "$supervisor"
  test "$(shasum -a 256 "$supervisor" | awk '{print $1}')" = "${TT_U1_SUPERVISOR_SHA256:?}"
  export TMPDIR="$PWD/node_modules/.tmp" OPENSPEC_TELEMETRY=0
  bun "$supervisor" --check --id "${TT_U1_RUN_ID:?}" --manifest-sha256 "${TT_U1_MANIFEST_SHA256:?}"
  TT_REAL_AGENTS=1 bun "$supervisor" --run --id "$TT_U1_RUN_ID" --manifest-sha256 "$TT_U1_MANIFEST_SHA256"
)
```

## Scope and isolation

- Use two fresh, independent local repositories seeded from the same committed
  `main` tree with one small valid OpenSpec change `u1-live-marker`. Each has a local
  bare `origin` for target sampling. No hosted remote. Separate repositories prevent
  A's retained review lane from conflicting with B. Place state, repositories,
  worktrees, sockets, temp homes, control databases, journals and evidence beneath
  `$PWD/target/u1/<run-id>/` in private directories. Refuse symlinks, existing state
  or socket names of 104 bytes or more. Use short names, for example a fresh
  four-character run ID and `a/c/run/lanes.sock`, `a/r/tt.sock` relative to its
  root for A, with `b` for B. Review the resolved paths before use.
- Dispatch `task.dispatch` once per repository with `kind=change`, its registered
  `repoId`, `changeId=u1-live-marker` and the pinned Codex `instanceId`. Use the
  normal C11 first turn and a change mandate with no injected secrets, no automatic
  retries or fix turns and no publication. The only task is to create `marker.txt`
  with the bytes `TT_U1_OK` plus LF, verify the line and tick that task. Its exact
  base clause is `Verify:` followed by the backticked command `grep -Fxq TT_U1_OK marker.txt`.
  The lead checks that the base lacks the file. Keep the task definition unchanged.
  Use the file-edit tool for both writes. The only permitted agent shell commands
  are `cat openspec/changes/u1-live-marker/tasks.md`, `grep -Fxq TT_U1_OK marker.txt`
  and `tt report ready --summary TT_U1_OK`, each once in the lane, without
  combinations or retries. Bind any approval to the exact path, action, lane, thread,
  turn and item. Reject unexpected actions even if the CLI auto-approved them.
- C7 validates and probes each rendered profile with `/usr/bin/sandbox-exec -f "$profile" /usr/bin/true`
  before launching the pinned CLI under it. Require C8's profiled `codex --version`,
  memory-only `codex mcp list --json` and `codex app-server` with the exact
  `isolationArguments(inventory, "contract")` overrides. Require no active hooks,
  plugins, skills or MCP tools, no login shell or interactive terminal, a read-only
  thread and restricted external sandbox turns. Deny control, siblings and trust
  configuration writes. Keep the terminal supervisor separate from the lane host.
- Only the agent may use the reviewed C7 CONNECT proxy, restricted to
  `chatgpt.com:443` and `auth.openai.com:443`, with no direct fallback. Require
  explicit coverage for model traffic, retained login, refresh and any Codex-owned
  history or state access. C8's prior exception does not carry over. If the CLI
  needs access outside this checkout or any unapproved endpoint, stop and return
  to the owner. Never inspect credential files, inherit provider secrets, print
  environment values or retain raw protocol frames.
- C12 runs `grep -Fxq TT_U1_OK marker.txt` and the default
  `openspec validate u1-live-marker --strict` on the detached candidate, offline
  with scrubbed environment, private temp home, no prepare or ignored-file reuse.
  No acceptance, archive, push, PR, merge, discard or branch deletion.

## Publication prerequisites outside this run

C16 must stop at review. The local bare remote and fake forge cannot demonstrate
hosted push or pull request access. The core's `run()` omits `HOME` and
`SSH_AUTH_SOCK`, disables global Git configuration and terminal prompts, and
`safeGit` clears helpers with `credential.helper=`. A working interactive shell
login does not establish that the daemon can authenticate.

Before any separately authorized publication, verify noninteractive Git access
to the intended remote and branch through an explicitly approved SSH agent
socket or HTTPS credential helper. Verify the intended GitHub CLI account and
repository permissions separately with `gh auth status` and read-only checks
under the daemon's actual environment. The CLI needs its approved login context.
Keep both authentication paths outside the lane and verifier. Never read login
files, print tokens or pass through the entire shell environment. If preflight
fails, stop before acceptance and return the missing authorization to the owner.

## A — restart in flight, then prove candidate binding

1. After the first real `turn/start` is acknowledged, hold the exact marker edit
   approval pending. Record task, attempt, generation, lane, thread and turn IDs,
   core PID and boot ID, host and agent PIDs with start identities, connection
   epoch, journal head and applied offset. Require a live turn and no completion.
2. The supervisor calls `process.kill(corePid, "SIGKILL")` **only on its verified
   test core child** at this barrier. It observes that child's exit and samples
   host and agent liveness while core is absent. Never signal a process group.
   Restart core once against the same database and socket. Require a new core PID
   and boot ID, authenticated reconnection, unchanged live host and Codex process
   identities and the same pending item. Replay consecutive journal offsets through
   the reported head once. Reject a respawn, session replacement, duplicate start,
   lost request or completion before the restart.
3. Release the verified edit approval, then allow only the remaining listed
   operations. Require new activity on the original
   turn, the exact marker bytes, a completed turn, quiescence, `verifying` and
   `awaiting_review`. Stop at review. Record the transition sequence and the
   `module:verification` result for the same attempt. An incomplete or manual-only
   review fails this check.
4. Compare all four fields (`candidateSha`, `headSha`, `dirtyDigest`, `targetSha`)
   across the C11 pinned candidate, current task, verification request, result,
   `evidence.bundle` record and file. Check the candidate ref
   `refs/talktalk/candidates/<attemptId>/<n>`, matching target pin and candidate
   tree bytes, and recompute the lane digest with C11 `digest`. Require matching
   task ID and evidence reference. Run `evidenceFiles(control, redactor).read(ref, candidate)`
   and compare the SHA-256 of the exact file bytes to the record digest and task
   `bundleDigest`. Require `pass`, both check exits zero, no timeout, no denial
   and the original base tasks digest. Retain only safe IDs, digests and outcomes.
   With the verified paths and IDs from A, independently check the pinned object
   and bundle from the checkout root. Set `REPO` to A's local primary repository,
   `CONTROL` to A's private control directory, `N` to the recorded candidate
   ordinal, and the remaining variables from the committed task and evidence row.
   Check that both paths resolve inside A's root and all IDs match the typed
   records before running the commands.

```sh
(
  set -eu
  : "${REPO:?}" "${CONTROL:?}" "${TASK_ID:?}" "${ATTEMPT_ID:?}" "${N:?}"
  : "${CANDIDATE_SHA:?}" "${TARGET_SHA:?}" "${EVIDENCE_REF:?}" "${BUNDLE_DIGEST:?}"
  test "$(git --git-dir="$REPO/.git" rev-parse --verify "refs/talktalk/candidates/$ATTEMPT_ID/$N")" = "$CANDIDATE_SHA"
  test "$(git --git-dir="$REPO/.git" rev-parse --verify "refs/talktalk/targets/$ATTEMPT_ID/$N")" = "$TARGET_SHA"
  bundle="$CONTROL/evidence/$TASK_ID/$CANDIDATE_SHA/$EVIDENCE_REF.json"
  test "sha256:$(shasum -a 256 "$bundle" | awk '{print $1}')" = "$BUNDLE_DIGEST"
)
```

## B — cancel a second live attempt

Start a fresh lane with a distinct task and attempt. Hold the first marker edit
request pending, with the start acknowledged and no application write in flight.
Never approve the edit. Record the contiguous journal head and outbox watermark.
Issue one owner `task.cancel` for B's task ID. Record the committed `cancelled`
transition sequence, new control version and superseded pending or claimed effects
on `attempt:<attemptId>`. Keep the journal and delivery observers active through
host exit, worker drain and a final recovery scan of the persisted outbox.

Correlate every outbound journal offset with its `outboxId`, `claimEpoch` and
effect type. From the pre-cancel barrier through shutdown require **zero** later
start, turn, answer, tool response or retry deliveries, including any stale queued
work. Account separately for the cancellation interrupt and `dispatch.stop`.
Require the interrupt and stop receipts, process exit and lane stop records,
empty contained membership, dead host and agent identities, no remaining
sendable effect and no marker edit. A cancelled row alone is insufficient.
A gap, ambiguous ordering, missing receipt or unknown outcome fails the run.

## Abort, cleanup and record

On drift, unexpected activity, lost isolation, a failed assertion, missing proof
or timeout, stop before the next step. Bound inventory and provider checks to
60 seconds each and each live phase to 120 seconds. Send Ctrl-C once to the
foreground supervisor, or `kill -TERM "$SUPERVISOR_PID"` after verifying its
identity. Wait for shutdown and pipe drainage. Do not kill by name, force-kill
the supervisor, retry, relax the profile or proceed to B after A fails.

On success or abort, have C7 stop only this run's contained members, close
the proxy, sockets and stores, and verify all recorded PIDs have exited.
Preserve both worktrees and private evidence. Do not delete state or reuse it.
If containment cannot be confirmed, escalate to the owner. On suspected
credential exposure stop and report without copying the value.

The lead runs `git status --porcelain` and records the date, reviewed pins,
run ID, exit status, A and B identifiers, before/during/after liveness and
replay offsets, binding comparisons, check exits, cancellation sequence,
post-cancel counts and cleanup results in [verify.md](verify.md). Give separate
pass/fail verdicts for binding, cancellation and restart. Include only redacted
summaries and evidence digests. Tick 5.6 only after the lead confirms all three
with complete evidence and a clean shutdown.
