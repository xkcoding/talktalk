# Design: lane-host-sandbox

## Context

See `proposal.md` for motivation. The architecture is fixed by `docs/architecture/overview.md` §2.6.1 (lane host), §2.6.2 (lane sandbox and owner channel), §2.6.3 (fencing), §2.14 (endpoints), §4.2 (`tt`), §8.2 (restart recovery) and §8.5 (faults); this design records how the `lane-host` capability realizes them and which choices are still open to spike S4.

Constraints:
- One binary: `apps/core/src/main.ts` dispatches `serve | lane-host | tt <cmd>` (overview §2.1). `main.ts` is owned by `daemon-lifecycle` (C6); this change exports entry functions from `apps/core/src/lanes/` and `apps/core/src/tt/` that C6 wires.
- Layering: `lanes/` and `tt/` are effect/adapter-level code; pure decisions (offset bookkeeping, fencing checks, profile rendering) are sans-IO functions so they are unit-testable (ADR 0003 §2.4).
- Tests run under the isolation preload (temp HOME, blocked `codex`/`claude`/`security`, loopback-only network). The real-sandbox suite needs macOS and `sandbox-exec`; it runs in the macOS CI job.

## Goals / Non-Goals

**Goals:** a lane host that is small enough to audit; durable, ordered, redacted journal; exactly-once catch-up; fenced writes; a profile generator whose output is deterministic and validated; a `tt` channel that is lane-scoped by construction; an escalation probe that proves the boundary on a real profile.

**Non-Goals:** socket listeners in the core (`core-transport`); agent protocol parsing beyond line framing (`codex-adapter`); attempt state, worktree creation, credential lookup (`dispatch`, `credentials`); verify sandbox profile (`verification`).

## Decisions

### D1. Lane host is a detached process per lane, not a launchd job and not a core child

The core spawns `talktalk-core lane-host --lane <id>` with `setsid` semantics (new session, new process group) and the core's plist sets `AbandonProcessGroup = true`, so launchd does not kill lanes when the core job exits (overview §1 "Process facts", §2.6.1; `launchd.plist(5)`).

Alternatives: (a) agent as a direct child of the core — lanes die with the core (rejected by RA6); (b) one launchd job per lane — each new plist triggers a background-item notification and is written per dispatch (overview §2.6.1, S3b §10); (c) herdr pane per lane — terminal scraping, violates P4.

Trade-off: one more process per lane and a journal to manage. Verified by S4 (lane survives `launchctl kickstart -k`); until S4 reports, the claim is untested (R-A5).

### D2. Journal format: append-only NDJSON with offset, epoch, direction

`<control dir>/lanes/<laneId>/journal.ndjson`, one record per line: `{offset, connEpoch, dir: "in"|"out"|"meta", at (monotonic + wall), payload}`. `in` = a raw agent line after redaction; `out` = a core write with `(outboxId, claimEpoch)`; `meta` = process start/exit, journal-unavailable, lane stop. `fsync` (or `fdatasync`) before forwarding. Offsets are record numbers, not byte offsets, so a torn last line is detectable and dropped on reopen.

Recording outbound writes in the same journal gives one total order of "what we sent" versus "what the agent said". `decision-relay` uses it to tell an acknowledgement of our answer from a request the agent cleared (overview §2.5.1 "Acknowledgement"/"Cleared requests").

Alternatives: SQLite file per lane (heavier, a second writer process on SQLite files in the control dir); journaling in the core's DB (impossible while the core is down, which is the case the journal exists for).

### D3. Acknowledgement protocol

The core applies each `in`/`meta` record as an `agent.event` command with receipt key `(laneId, offset)` (overview §3 T6, §8.3) through `core-store`'s `commit()`, then sends `ack{offset}`. The lane host persists `ackedOffset` next to the journal (atomic rename) and, on (re)connect, streams every record with `offset > ackedOffset`. Duplicate delivery is harmless because the receipt makes the apply idempotent. This is at-least-once delivery with idempotent apply, which yields exactly-once effects (INV-DISPATCH-007).

### D4. Lane lease and claim-epoch fencing in the lane host

Each core connection gets a lane lease id when it authenticates; a newer authenticated connection supersedes the older lease (protects against a zombie core after restart). For writes, the lane host keeps `maxEpoch[outboxId]` and refuses `claimEpoch < maxEpoch` (overview §2.6.3 "The lane host additionally refuses a write whose claim epoch is older"). This is a second fence behind `core-store`'s send gate (INV-OUTBOX-003/-004); the lane host never decides whether a write *should* be sent, only whether it is fresh.

### D5. Profile generator: data model plus renderer, rules per S4

A pure function `renderProfile(input) -> string` from `{laneId, worktree, gitCommonDir, laneRuntimeDir, agentHome, readPaths[], networkHosts[], systemPaths[], controlDir}`. Validation rejects relative paths, paths not equal to their `realpath`, and any allow rule whose subtree contains `controlDir`. The deny rules for the control dir are emitted last (Seatbelt: later rules win for the same operation) so no earlier allow can override them. The concrete SBPL rule set for git common-dir writes, mach/IPC services Codex needs, network filters (Seatbelt filters by remote address/port; hostname allowlisting may need a local proxy) and the Codex inner-sandbox variant (`workspaceWrite` with restricted `readableRoots` nested vs. `externalSandbox`) are **per S4** and recorded in the S4 report before apply.

Sources: overview §2.6.2 table; Codex app-server "Sandbox read access" (CX) — Codex's own macOS sandbox is a Seatbelt policy; `sandbox-exec(1)`.

Alternatives: separate macOS user per lane (account management, file ownership friction), VM/container (heavy on macOS, no native Seatbelt parity) — overview §12.4 "Lane isolation".

Open to S4 without changing this spec: whether network allowlisting by hostname needs a per-lane egress proxy run by the lane host. If it does, the proxy is part of the lane host and the profile allows only loopback to it.

### D6. `tt` channel: socket path is the capability

`tt.sock` lives in a short `<laneRuntime>` (sun_path ≤ 104 bytes, overview §2.14) outside the control dir; only lane L's profile allows connecting to L's socket. No bearer token in the environment (any process in the lane could read it, §2.6.3). The `tt` client is the same binary (`tt` subcommand) exposed through a shim dir prepended to PATH. Calls are framed JSON with `{clientCallId, generation, cmd, args}`; the lane host forwards `tt.report | tt.ask | tt.artifact` to the core and rejects anything else locally ("not permitted") and also forwards an audit fact. `tt ask` holds the client connection open; the core's answer arrives as a lane-host message and is written to the waiting client; delivery is confirmed or "no waiter" is returned (the core keeps the answer for idempotent pickup, owned by `decision-relay`).

### D7. Redaction in the lane host before the journal

The lane host holds injected values in memory (passed over the authenticated lane-host connection at start, never on argv or disk) and runs `credentials`' redaction (pattern rules + exact values) over the string values of each parsed JSON line before journaling (overview §2.12). Lines that fail to parse are redacted as raw text.

### D8. Escalation probe on a real profile, stand-in sockets

The probe binary (`packages/testkit/src/sandbox/`) runs under `sandbox-exec -f <generated profile>` with a temp control dir in which the test creates stand-in Unix listeners at the owner-socket and lane-host-socket paths, a fake token, a fake DB file and a fake journal. Because `core-transport` (C5) is in the same batch, this suite cannot use the real owner socket; the integrated check against the real owner socket (including its sandboxed-peer rejection) runs in `slice1-acceptance` (C16). The probe also performs positive checks (worktree read/write, own `tt.sock`) so an over-restrictive profile fails visibly.

## Interfaces consumed

| From capability | What this change uses |
|---|---|
| `protocol` (C0) | Lane-host wire schemas (hello/auth, record, ack, write, writeResult, probe, stop, tt forwarding, answer delivery), `tt` call schemas, error codes, invariant registry entries (INV-LANE-001..004, INV-DISPATCH-007/-009, INV-SEC-001) |
| `core-store` (C1) | `commit()` with receipts keyed by `(laneId, offset)`; outbox row identity and claim epoch on writes; injected Clock, Scheduler, IdGen; migration registration for the `lanes` table (lane id, host token hash, acked offset, lease) |
| `credentials` (C3) | Redaction function (patterns + exact values); it is batch 1.1, already merged when this change applies |
| Spike S4 | Profile rules, Codex sandbox variant, kickstart survival evidence |

## Interfaces provided

| To capability | What |
|---|---|
| `dispatch` (C11) | `startLane(spec)`, `stopLane(laneId)`, `probeLane(laneId)`, lane-lost and process-exited facts, journal record stream as `agent.event` commands |
| `core-transport` (C5) | A handler that takes an authenticated lane-host connection (C5 owns the listener and peer checks) |
| `codex-adapter` (C8) | Ordered `in` records per lane with `connEpoch`, `out` records with `(outboxId, claimEpoch)` |
| `decision-relay` (C13) | `tt.ask` forwarding, answer delivery with delivered / no-waiter result, write ordering in the journal |
| `daemon-lifecycle` (C6) | Entry functions for `lane-host` and `tt` subcommands |

## Risks / Trade-offs

- [Codex cannot run nested in Seatbelt] → S4 picks `externalSandbox`; the outer profile is the boundary either way (overview §2.5.1 "Sandbox policy").
- [Hostname network allowlisting not expressible in SBPL] → per-lane egress proxy inside the lane host (D5); decided by S4 before apply.
- [`~/.codex` readable inside the lane] → R-A9: network allowlist; Codex inner `readableRoots` if nesting works.
- [`sandbox-exec` removed in a future macOS] → R-A10: re-check on every macOS major; the profile renderer is isolated so a replacement backend changes one module.
- [fsync per record costs latency] → batching is allowed only if no record is forwarded before its batch is durable.

## Migration Plan

New code; no existing data. Rollback = do not register the module (C16 owns registration).

## Open Questions

- Journal retention and compression schedule (overview Q15 recommends keep all, compress after 30 days); does not change this spec.
