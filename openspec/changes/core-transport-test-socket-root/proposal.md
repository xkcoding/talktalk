# Proposal: core-transport-test-socket-root (test-harness patch to `core-transport`)

- **Stage:** 06 (build), `docs/process/stages.md`. Test infrastructure only; no product behaviour
  changes.
- **Owner:** C5 `core-transport` (`openspec/changes/core-transport/`). Paths touched:
  `apps/core/src/transport/native.test.ts`, `apps/core/src/transport/testing/**`, one new test file
  under `apps/core/src/transport/`, a short note in `apps/core/src/transport/README.md`, and this
  change directory.
- **Consumer:** C16 `slice1-closed-loop-e2e` task 7.3 (final gate: `openspec validate --all --strict`
  and `bun run check:fast`). C16 may not edit C5 paths (`openspec/changes/slice1-closed-loop-e2e/design.md`,
  "Each owning change exposes its failpoints and ports itself; C16 never edits another change's
  paths").
- **Serves:** `docs/product/vision.md` §4 P2 (evidence over claims: the delivery gate must be able to
  pass in the checkout where a lane does its work, otherwise "done" cannot be verified there) and P8
  (quality by mechanism: the gate is the mechanism; a gate that fails on checkout depth is noise that
  trains people to ignore it); §5 U1 (a dispatched change is verified against its tasks in its own
  lane worktree before merge).

## Why

`bun run check:fast` fails in the C16 lane worktree with all 13 `INV-TRANSPORT-001 native Unix …
platform contract` tests red, before any transport behaviour is exercised. The lane ran the gate the
way `openspec/changes/u1-verify-finalize/RUN-PLAN.md` prescribes, with `TT_TEST_SOCKET_ROOT="$PWD"`
and `TMPDIR="$PWD/node_modules/.tmp"` (`/tmp/tt-review/c16-gaps-raw.txt`, gate log: 13 failures).

Root cause, from `apps/core/src/transport/native.test.ts` lines 22–34 (`socketRoot()`):

- When `TT_TEST_SOCKET_ROOT` is set, it is the only candidate base ("Use the requested base
  exclusively when provided", introduced in 3f2a8171).
- The root is `mkdtemp(<base>/.transport-)`, so the longest socket is
  `<base>/.transport-XXXXXX/run/lanes.sock`: 33 bytes on top of the base.
- The production check `endpointPath` (`apps/core/src/transport/bind.ts`) rejects 104 or more UTF-8
  bytes (macOS `sun_path`). A base of 71 bytes therefore gives exactly 104 bytes and is refused.
- The C16 lane worktree `<home>/code/xkcoding/talktalk.lanes/slice1-closed-loop-e2e` is 71 bytes on
  the owner's machine. Measured in the lane: `Buffer.byteLength(process.cwd()+"/.transport-XXXXXX/run/lanes.sock")` printed `104`, and
  a base one byte shorter passes all 13 probes. `socketRoot()` throws
  `no socket root keeps <root>/run/lanes.sock under 104 bytes`, which every scenario reports.

Lane worktrees live at `<repo>.lanes/<change-name>`. On the owner's machine that prefix is 49 bytes,
so any change name of 22 or more characters already exceeds the 70-byte budget (this change's own
lane path is 80 bytes).

## What Changes

- Move the transport test socket-root allocator out of `native.test.ts` into a test-only module under
  `apps/core/src/transport/testing/`, so it can be tested on its own and shared by the native probe.
- Shorten the per-run root name to a 3-byte marker plus the 6-byte random suffix (25 bytes of
  overhead instead of 33), raising the usable base length from 70 to 78 bytes. The native probe's
  argument guard accepts the new marker instead of `.transport-`.
- Require a nonempty `TT_TEST_SOCKET_ROOT` to name an absolute, existing directory.
  Reject configuration and creation failures immediately. Only a valid base over the socket
  budget falls back to the isolated temp directory and then `/private/tmp`, the candidates used
  when the variable is unset or empty.
- When no candidate works, fail before spawning the probe with one message that lists every
  candidate, its resulting socket path length in bytes or its creation error code.
- Add a regression test that runs the allocator and one native probe scenario from a deliberately long
  working directory used as `TT_TEST_SOCKET_ROOT` (71 bytes, the exact failing length), plus boundary
  cases for the byte budget, multi-byte paths and fallback.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `core-transport`: adds requirements on how the native contract tests choose their socket root
  (limit, candidate order, failure report, production limit unchanged, critical errors).
  The capability is still defined by the unarchived `openspec/changes/core-transport/` change, so the
  delta is an ADDED requirement; the production requirement "Owner transport uses a protected Unix
  socket" (104-byte rejection) is not modified.

## Non-goals

- Any change to production transport code: `bind.ts` (`endpointPath`, the 104-byte check),
  `bind-native.ts`, `listener-native.ts`, `server.ts`, `peer-native.ts` stay byte-identical.
- Socket roots of other modules' fixtures: `apps/core/src/lanes/testing/core.ts` (`shortRoot`) and
  `apps/core/src/lanes/testing/lane-fs.ts` also read `TT_TEST_SOCKET_ROOT` but belong to the lane
  changes; they are not reported failing and are not touched here.
- A shared allocator in `packages/testkit`, changes to the isolation preload, `TMPDIR` handling, or
  the gate scripts.
- Relative-path binding, symlinked short roots or any other way of beating `sun_path`: binding
  requires an absolute canonical path and rejects symlinked ancestors (`checkAncestors`).

## Impact

Test-only. Affected: `apps/core/src/transport/native.test.ts`, `apps/core/src/transport/testing/native.ts`
(argument guard), a new `apps/core/src/transport/testing/socket-root.ts` and
`apps/core/src/transport/socket-root.test.ts`, plus a note in `apps/core/src/transport/README.md`. No dependency, API, wire, storage or UI change.

## Guardrails and human review points

- Red first (AGENTS R11): the regression test runs against the extracted but unchanged allocator and
  must fail at the 71-byte base before the fix; the failure is quoted in the commit body.
- The production limit is guarded by the existing `bind.test.ts` boundary test and a diff check that
  no production file under `apps/core/src/transport/` changed.
- No test is skipped or weakened; the 13 native scenarios keep their assertions.

## Success criteria

- `bun test apps/core/src/transport/native.test.ts` passes with `TT_TEST_SOCKET_ROOT` set to a
  71-byte real directory (the C16 lane length) and with it unset.
- The regression test passes on macOS; on Linux CI its allocator cases pass and the native scenario
  asserts the documented refusal, as `native.test.ts` already does.
- `bun run check:fast` exits 0 in the C16 lane worktree (manual check by the lead, C16 task 7.3).
- `openspec validate --all --strict` exits 0.

## Security considerations

- Roots are still created with `mkdtemp` (random suffix, no reuse of existing directories), chmod
  0700 before use, resolved to real paths (binding rejects symlinked ancestors) and removed in
  `finally`, as today.
- The fallback writes only to the two locations the allocator already uses when the variable is
  unset (isolated temp directory, `/private/tmp`). Under a sandbox that denies them, creation fails
  and the allocator reports it; it never widens a sandbox and never writes under the owner's home.
- No credentials, tokens or production control directories are involved; the probe still runs with
  the parent's isolated environment.

## Risks and dependencies

- A lane that sets `TT_TEST_SOCKET_ROOT` to keep sockets inside the worktree now may get a root in
  `/private/tmp` when its path exceeds 78 bytes. This is a deliberate trade-off (design D2); the
  alternative is a hard failure for every lane name of 30 or more characters.
- Depends on nothing new. C16 task 7.3 depends on this change.
