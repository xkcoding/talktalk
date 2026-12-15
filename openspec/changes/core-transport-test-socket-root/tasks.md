# Tasks

All tests run under the isolation preload (ADR 0003 §2.4). Paths touched:
`apps/core/src/transport/native.test.ts`, `apps/core/src/transport/testing/**`,
`apps/core/src/transport/socket-root.test.ts`, `apps/core/src/transport/README.md`, `.gitignore` and this change
directory. Production transport sources (`bind.ts`, `bind-native.ts`, `listener-native.ts`,
`server.ts`, `peer-native.ts` and the rest outside `testing/`) MUST NOT change. Red first (AGENTS
R11): the regression test in 2.2 must fail on the unchanged allocator, and the failure is quoted in
the commit body.

## 1. Artifacts

- [x] 1.1 Write proposal, design, the `core-transport` spec delta and tasks. Verify: `openspec validate core-transport-test-socket-root --strict`

## 2. Extract and red-first test

- [x] 2.1 Move `fits` and `socketRoot` from `native.test.ts` into `apps/core/src/transport/testing/socket-root.ts` with injectable inputs (override value, fallback bases, `realpath`, `mkdtemp`) and the current defaults, without changing behaviour: same `.transport-` name, override still exclusive, same error text. Export the root marker and use it in the probe guard in `testing/native.ts`. Verify: `bun test apps/core/src/transport/native.test.ts` (13 pass, unchanged)
- [x] 2.2 Add `apps/core/src/transport/socket-root.test.ts` covering every scenario of the delta: 71-byte requested base used as the spawned probe's working directory (macOS: `server` scenario prints `native-check: PASS`; elsewhere: `unsupported_listener`), 78-byte base gives a 103-byte `lanes.sock` inside the base, 79-byte base falls back, multi-byte base skipped by byte length, all candidates too long or failing with injected `EPERM` produce one error listing each and create nothing, unset override ignores the working directory, an unmarked root is refused by the probe, and each allocated root is removed afterwards. Build the exact-length bases as real directories under the private scratch selected in 5.3 and remove them in `finally`. Run it against the 2.1 allocator and record the failures (the 71-byte case must fail with `no socket root keeps <root>/run/lanes.sock under 104 bytes`). Verify: `bun test apps/core/src/transport/socket-root.test.ts` (fails before 3.1, passes after)

## 3. Fix

- [x] 3.1 In `testing/socket-root.ts`: switch the root name to the `.tp` marker plus the `mkdtemp` suffix; make the override the first candidate followed by the isolated tmpdir and `/private/tmp`; apply the explicit override rules in 5.2 and skip a temporary candidate when `realpath` fails, the helper socket path does not fit (checked with production `endpointPath`) or `mkdtemp` throws; when none succeeds, throw one error listing each candidate with its byte length or error code. Update the probe guard through the shared marker. Verify: `bun test apps/core/src/transport/socket-root.test.ts apps/core/src/transport/native.test.ts`
- [x] 3.2 Confirm production behaviour is unchanged: the 103/104-byte boundary test still passes and no production transport source differs from the base revision. Verify: `bun test apps/core/src/transport/bind.test.ts` and `git diff --exit-code origin/main -- apps/core/src/transport ':(exclude)apps/core/src/transport/testing' ':(exclude)apps/core/src/transport/*.test.ts' ':(exclude)apps/core/src/transport/README.md'`
- [x] 3.3 Check the allocator and native scenarios are stable under random order and repetition. Verify: `bun test apps/core/src/transport/socket-root.test.ts apps/core/src/transport/native.test.ts --randomize --rerun-each 5`
- [x] 3.4 Document in `apps/core/src/transport/README.md` how native tests choose their socket root (marker, `TT_TEST_SOCKET_ROOT` preferred then the two temp candidates, 78-byte base budget, production limit unchanged). Verify: `grep -n "TT_TEST_SOCKET_ROOT" apps/core/src/transport/README.md`

## 4. Consumer check and gates

- [x] 4.1 Run the gate in the C16 lane worktree the way C16 runs it. Verify: manual: the lead runs `bun run check:fast` in the `slice1-closed-loop-e2e` lane worktree with `TT_TEST_SOCKET_ROOT="$PWD"` and `TMPDIR="$PWD/node_modules/.tmp"` after rebasing it on this change, and confirms all 13 `INV-TRANSPORT-001 native Unix … platform contract` tests pass and no `.tp*` directory is left in the worktree or `/private/tmp`.
- [x] 4.2 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast`

## 5. Independent review (R11)

- [x] 5.1 MED-1 Read `TT_TEST_SOCKET_ROOT` by default with or without options and pin the fallback order. Verify: `bun test apps/core/src/transport/socket-root.test.ts -t MED-1`
- [x] 5.2 MED-2 Reject relative, missing, non-directory and unusable explicit bases. Only an existing directory over budget may fall back. Update the spec and design. Verify: `bun test apps/core/src/transport/socket-root.test.ts -t MED-2` and `openspec validate core-transport-test-socket-root --strict`
- [x] 5.3 LOW-1 Place private scratch under the requested base or isolated temporary directory. Use a shorter base only for exact-length fixtures that cannot fit. Verify: `bun test apps/core/src/transport/socket-root.test.ts -t LOW-1`
- [x] 5.4 LOW-2 Require an absolute probe root with exactly `.tp` and six ASCII alphanumeric characters. Verify: `bun test apps/core/src/transport/socket-root.test.ts -t LOW-2`
- [x] 5.5 LOW-4 Ignore current and legacy socket directories left by killed tests in `.gitignore`. Verify: `git check-ignore -q .tpABC123/store.sqlite && git check-ignore -q .transport-ABC123/run/core.sock`
