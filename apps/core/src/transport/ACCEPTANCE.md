# Core transport acceptance

Current round-two evidence: [ROUND2.md](ROUND2.md). Earlier counts below are historical.

The final cross-review result and current gate counts are in [REVIEW.md](REVIEW.md).
The initial delivery results below are historical evidence.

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

## Repeated owned suite (task 3.2)

```sh
bun test apps/core/src/transport packages/protocol/test/invariant-registry.test.ts \
  --randomize --rerun-each 10
```

Result: **920/920 passed**, 0 failed, 2880 parent assertions, seed 1541319107.
Counts below are executed cases (ten runs of each case), not distinct requirements.

| Suite              | Passed / total | Evidence boundary                                               |
| ------------------ | -------------- | --------------------------------------------------------------- |
| Binding            | 140 / 140      | Deterministic filesystem/authority ports                        |
| Authentication     | 280 / 280      | Fake peer matrix plus real temporary token files/SQLite         |
| Ingress            | 240 / 240      | Synthetic peers, injected time, frame and principal checks      |
| Snapshot           | 50 / 50        | Real temporary store, controlled commit/rollback interleavings  |
| Reconnect          | 50 / 50        | Deterministic loss, generation fencing and bounded queues       |
| Presence           | 60 / 60        | Fake sink; delivery, disconnect and five rejection cases        |
| Receipts           | 70 / 70        | Real store/reopen, lost result, payload conflict, effect safety |
| Native Unix        | 20 / 20        | Actual kernel/Unix process boundary; see task 3.1 above         |
| Invariant registry | 10 / 10        | Read-only consistency check; no C0 files changed                |

The explicit parameterized authentication rejection matrix passed **150/150**
(nine owner and six helper cases). Parameterized ingress refusal groups passed
**190/190** (three pre-auth, two major-version/auth, four owner input, six helper
scope/epoch and four framing-bound cases). These counts exclude other tests that
mix positive controls and rejection assertions. Snapshot/reconnect race and
recovery cases passed **100/100**; receipt cases passed **70/70**.

The reconnect fixture covers **15 synthetic lane identities**. The accepted
baseline is `parallel.allAgentSessions.maxPerDay = 15`,
`statusPolls.manualPolls = 55`, `statusPolls.scheduledStatusCommands = 637`.
Those historical sessions are not a measured lane concurrency limit. These local
checks do not establish workflow savings or reduced owner attention.

## Repository gates (task 3.3)

Final `bun run check:fast`: **all green**, exit 0.

| Step                  | Status | Time  | Note                     |
| --------------------- | ------ | ----- | ------------------------ |
| format                | PASS   | 0.1s  | 30 changed files         |
| lint                  | PASS   | 1.2s  | 26 files                 |
| css-motion            | SKIP   | 0.0s  | No changed CSS           |
| typecheck             | PASS   | 0.7s  | 1 project                |
| tests                 | PASS   | 43.4s | @talktalk/core           |
| tests --rerun-each 10 | PASS   | 14.2s | 8 new/changed test files |

- `openspec validate --all --strict`: 18/18 items passed.
- `bun run ratchet`: zero suppressions, zero files over 400 lines and zero knip
  findings, all at baseline zero. Initial knip findings were resolved by keeping
  internal helper/type names private and using `BindError` for native startup
  failure; no baseline was raised.
- `committed --config committed.toml origin/main..HEAD`: passed for the completed
  task commits; the final task commit also runs the commit-message hook.
- Platform review found that TypeScript CI runs on Ubuntu. The two native cases
  check explicit unsupported-platform refusal there; on macOS they execute the
  real child scenarios above. This run verifies macOS behavior, not Ubuntu CI.

Only transport files and this change's task ticks were edited. Store/protocol,
test isolation guards, CI, governance and ratchet configuration remain unchanged.

## Cross-review native acceptance (task 5.3)

The initial counts above are historical; the final review gate is recorded separately.
The expanded native suite passed 9/9 scenarios (18 parent assertions), exit 0,
seed 2853110909. Added actual socket checks cover:

- Own-process `lsof` inventory has no TCP listeners while both endpoints serve.
  A temporary loopback TCP listener is a negative control proving detection;
  closing it restores an empty inventory. It exists only in this fixture.
- Native stale inode takeover requires explicit singleton stale authority;
  refusal preserves the inode and authorized replacement accepts a real client.
- The real HelperRegistry closes a live helper on revocation without another
  inbound frame. A second lane stays usable. Same-lane takeover closes the older
  connection despite its higher client epoch.
- A paused Unix reader recovers 50 ordered changes through observed native
  `drain` events. A second pause exceeds the queue byte cap and receives the
  resnapshot error, while another client receives all 1,000 committed changes
  and a pong. Temporarily enlarging the production queue bound makes this test
  fail: expected `closed`, received `unbounded`. The mutation was restored.

These are coverage additions for existing native behavior, not new claims that
all corresponding behaviors were broken. The pressure fixture uses real SQLite
commits, real socket writes and native peer inspection; no synthetic writable
flags or timer sleeps drive the test. The reviewed S4 evidence boundary above
still applies; the audit-token residual risk is documented in the change design.
