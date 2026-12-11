# Core transport acceptance

## Native gate (task 3.1)

2026-12-11, macOS arm64, Bun 1.4.4 (the installed runtime; dependency types are 1.4.5).

`bun test apps/core/src/transport/native.test.ts --randomize --rerun-each 10`
passed 20/20 cases, 40 parent assertions, seed 3580229402. Each server case also
executes native child assertions. The two scenarios cover:

- Real owner/helper Unix clients, 0700 directories, 0600 socket files, kernel
  UID/PID verification, valid owner/helper authentication, wrong-audience token
  and forged helper PID rejection.
- Complete snapshot, committed change before result, duplicate receipt on a new
  connection, and refusal to replace a live endpoint while it remains usable.
- Shutdown after the bound pathname is replaced preserves the replacement.

The native child uses an explicitly inherited **scrubbed** environment and a
parent-created temporary root in this checkout. SQLite, sockets and replacements
stay in that root, removed by the parent in `finally`. It uses synthetic tokens,
fake domain handlers/clocks and real kernel sockets/peer checks. No real agent,
Keychain, TCP listener, sandbox process or external network is involved.

Observed adapter differences from the initial path-listener approach:

1. Bun's path listener deletes a replacement pathname on close. Binding an
   AF_UNIX descriptor through libSystem and handing it to the Node event loop
   leaves pathname cleanup exclusively with the inode-checking binding policy.
2. Bun `realpathSync` on a socket returns `EOPNOTSUPP`; the test isolation layer
   invokes it before filesystem writes. Native checks therefore run in the
   isolated child, like process-boundary integration checks, rather than modifying
   or disabling the parent's guards. Native child I/O is not JS-guarded; its fixed
   fixture paths, scrubbed environment, source and cleanup are part of this gate.

S4 evidence was **reviewed, not rerun**: [S4 report](../../../../spikes/s4-sandboxed-codex/REPORT.md),
2026-12-10, criterion 8, records an unsandboxed positive control, wrong-token
rejection, lane-profile connection denial before the server, and
`REJECT sandboxed` with the weakened profile and known test token. The native
adapter uses the same checked `getpeereid`, `LOCAL_PEERPID` and
`sandbox_check(pid, NULL, 0)` mechanism from S4's `src/owner-socket.ts`.
Unknown/failed peer classification rejects; no UID-only fallback exists.
This is evidence for the reviewed macOS profile/runtime, not all future profiles
or an end-to-end C7/C16 deployment acceptance.
