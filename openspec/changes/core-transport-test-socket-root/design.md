# Design

## Context

See proposal.md (Why) for the failure and its measurement. The relevant code as of 3f2a8171:

- `apps/core/src/transport/bind.ts` `endpointPath(root, endpoint)`: requires an absolute, normalized,
  NUL-free root and throws `path_too_long` when `<root>/run/{core,lanes}.sock` is 104 or more UTF-8
  bytes. `lanes.sock` is the longer name. `bind.test.ts` ("UTF-8 byte bound and canonical paths are
  checked before I/O") pins the 103/104 boundary. This is production code and stays unchanged.
- `bind.ts` `checkAncestors`: every ancestor of the root must be a real directory, so the root must
  be a real path (no symlinked `/tmp`, `/var`).
- `apps/core/src/transport/native.test.ts` lines 14–34: `fits(root)` calls `endpointPath(root,
  "helper")`; `socketRoot()` builds the candidate list
  `TT_TEST_SOCKET_ROOT ? [realpath(override)] : [realpath(tmpdir()), realpath("/private/tmp")]`,
  picks the first where `<base>/.transport-XXXXXX` fits, and `mkdtempSync(<base>/.transport-)`. Each
  of the 13 scenarios chmods the root 0700, spawns `testing/native.ts <root> <scenario>` and removes
  the root in `finally`.
- `apps/core/src/transport/testing/native.ts` line 271: the probe asserts its root is absolute and its
  basename starts with `.transport-`, so it never operates on an arbitrary directory.
- The probes create nothing longer than `<root>/run/lanes.sock` (`native-extra.ts` uses
  `run/core.sock`, `startup-race.ts` connects to `run/core.sock`; the store is `<root>/store.sqlite`).
- `packages/testkit/src/isolation/home.ts`: under the preload `os.tmpdir()` returns
  `<TMPDIR>/talktalk-test-XXXXXX/tmp`, which on macOS with the default `TMPDIR` is already too long
  for a socket, so the default path today ends in `/private/tmp`.
- `TT_TEST_SOCKET_ROOT` is also read by `apps/core/src/lanes/testing/core.ts` and `lane-fs.ts`
  (lane changes' fixtures, out of scope) and is set to `$PWD` by
  `openspec/changes/u1-verify-finalize/RUN-PLAN.md` "to keep gate sockets local".

## Goals / Non-Goals

**Goals:**

- The 13 native contract scenarios run, rather than fail in setup, from any checkout depth, with or
  without `TT_TEST_SOCKET_ROOT`.
- The allocator is a small test-only unit with its own tests, including a long working directory.
- Setup failures stay loud and diagnosable: one message naming every candidate and why it was
  rejected.

**Non-Goals:**

- Changing the production limit or binding rules (proposal Non-goals).
- Making `TT_TEST_SOCKET_ROOT` mean the same thing in every module; the lane fixtures keep their own
  interpretation.

## Decisions

### D1. Extract the allocator into `apps/core/src/transport/testing/socket-root.ts`

The allocator becomes a function of explicit inputs: the override value, the fallback bases and the
filesystem calls it needs (`realpath`, `mkdtemp`), with production-test defaults
(`process.env.TT_TEST_SOCKET_ROOT`, `os.tmpdir()`, `/private/tmp`, `node:fs`). It exports the root
marker so the probe's argument guard and the allocator cannot drift. It keeps using `endpointPath`
from `bind.ts` as the fit test, so the test harness and production agree by construction on what
"fits" means (bytes, not characters).

- Alternative: keep the function inline in `native.test.ts` and test it through the 13 scenarios.
  Rejected: boundary and fallback cases would each need a native spawn, and the injected-failure
  cases (unwritable base) could not be expressed without changing the environment of every scenario.
- Alternative: put it in `packages/testkit` for all modules. Rejected for this change: the lane
  fixtures interpret the variable differently and belong to other changes; moving them is a separate
  decision. The transport module can be promoted later without changing its behaviour.

### D2. Validate the override before considering temporary directories

Read `TT_TEST_SOCKET_ROOT` at each call unless the options explicitly supply `override`.
An empty string or explicit `undefined` selects the temporary candidates. Reject relative
values before resolution. Resolve and stat the directory before checking length so even a
long typo or a regular file produces a configuration error. Only a real directory that
would exceed the socket budget permits fallback. A creation error such as `EPERM` stops
the run. Report the variable, the supplied value and the reason together.

Try the isolated `os.tmpdir()` and then `/private/tmp` lazily. Record resolution, length
and creation failures for these temporary candidates and return the first success.

- Alternative: keep the override exclusive (current behaviour) and only shorten the marker. It fixes
  the reported 71-byte lane but leaves a hard limit at 78 bytes, which the owner's lane naming scheme
  (`<repo>.lanes/<change-name>`, 49-byte prefix) crosses at a 30-character change name; this change's
  own lane is 80 bytes. Exclusivity buys locality only when it cannot be honoured anyway.
- Alternative: ignore the override in the transport test. Rejected: in a lane whose sandbox denies
  `/private/tmp`, the override is the only writable short base, and it was introduced for that use.
- Trade-off accepted: with a very deep worktree and the variable set, the root may land in
  `/private/tmp` (removed in `finally`, as without the variable). The fallback never writes anywhere
  the unset-variable path does not already write.

### D3. Shorter root marker: `.tp` plus the 6-byte `mkdtemp` suffix

Overhead per socket path drops from 33 bytes (`/.transport-XXXXXX/run/lanes.sock`) to 25 bytes
(`/.tpXXXXXX/run/lanes.sock`), so the largest base that fits goes from 70 to 78 bytes. The marker
stays a dot-prefixed, module-specific name so the probe guard still refuses an arbitrary directory,
and so a leaked root is recognisable in a temp listing.

- Alternative: no marker (`mkdtemp(<base>/)`), 22 bytes overhead, 81-byte budget. Rejected: loses the
  probe guard for 3 bytes.
- Alternative: hash the base into a short directory elsewhere. Same locality loss as D2's fallback
  with more machinery.
- `run/` and `lanes.sock` are fixed by `endpointPath` (production) and cannot be shortened here.

### D4. Report exhausted fallbacks before spawning

When all eligible temporary candidates fail the allocator throws
`no socket root keeps <root>/run/lanes.sock under 104 bytes: <base> (<n> bytes) | <base> (<code>) …`
and creates nothing. The 13 scenarios then fail with that message instead of a probe crash, which
is what the C16 lane needed to diagnose the gap.

### D5. Regression test from a long working directory

`apps/core/src/transport/socket-root.test.ts` builds exact-length directories under private
`.tpXXXXXX` scratch directories and removes them in `finally`. Prefer the configured base and
then the isolated temporary directory. A fixture cannot be shorter than its ancestors. Only
if neither parent can hold the requested byte length, resolve the system temporary directory
(`/tmp` on Linux, canonical `/private/tmp` on macOS). A short writable override therefore
needs no system temporary directory access.

- 71-byte base as override: the old allocator throws (red); the new one returns a root directly
  inside the base with `lanes.sock` at 96 bytes.
- 78-byte base: root inside the base, socket at 103 bytes; 79-byte base: root in a fallback
  candidate.
- A base whose character count fits but whose UTF-8 byte count does not falls through.
- Injected candidates that are all too long or whose `mkdtemp` throws `EPERM`: the error lists each
  one and no directory is created.
- On macOS, one native probe scenario (`server`, which binds both the owner and the helper endpoint
  through `serveEndpoint`, so `lanes.sock` is really bound; `testing/native.ts` `serverCheck`) is spawned
  with `cwd` set to the 71-byte directory and the root allocated with that directory as override; it
  must print `native-check: PASS`. On other platforms the test asserts `unsupported_listener`, as
  `native.test.ts` does, so Linux CI does not skip it.

## Risks / Trade-offs

- [The fallback hides that a lane's sockets left the worktree] → The roots are removed in `finally`;
  the location is the same one used without the variable. A sandbox that forbids it makes `mkdtemp`
  fail and the error names the attempt.
- [`/private/tmp` does not exist on Linux CI] → `realpath` failure is recorded like any other
  candidate failure; on Linux the native scenarios never allocate a root, and the allocator tests
  inject their bases.
- [Marker change strands old `.transport-*` roots] → Old roots are only left by killed runs, as today;
  none is reused because `mkdtemp` always creates a new directory.
- [Other modules still fail in deep worktrees] → Not reported by C16; `lanes/testing/core.ts` already
  uses a 1-byte prefix under the override. Out of scope; a separate change in the owning module if it
  appears.

## Migration Plan

None. Test-only; revert by restoring the inline allocator.
