# Proposal: lane-host-sandbox (C7, capability `lane-host`)

**Stage:** 05 (acceptance criteria). This change locks the acceptance bar for the lane host and the lane sandbox; no product code is written before the owner signs step 05 (AGENTS.md R1, `docs/process/stages.md` H1).

**Serves:** `docs/product/vision.md` U1 (supervise without polling), U2 (questions and answers flow through a structured channel), P1 (minimal attention), P3 (explicit scope, OS backstop), P4 (structured over scraped), P5 (honest durability), P8 (quality by mechanism); D-004 (local coding agents), D-010 (macOS arm64). Architecture: `docs/architecture/overview.md` §2.6.1, §2.6.2, §2.6.3, §2.14, §4.2, §8.2, §8.5, §9, INV-SEC-001, INV-DISPATCH-007, INV-DISPATCH-009; owner decisions OD3 (lane sandbox), OD7 (Codex keeps its login, not the owner's hooks/MCP), review findings RC1 and RA6.

## Why

Coding agents run as the owner's UID. Without an OS boundary, any command an agent runs can read the control directory, take the owner token and send owner commands (accept, allow, merge): the approval system would be decorative (RC1). Separately, agents today are children of whatever supervises them; if the supervisor restarts, running work is lost or silently orphaned (RA6). Slice 1 needs a trusted, minimal process per lane that (a) owns the agent's stdio, (b) writes every agent message to a durable journal before anything acts on it, (c) survives core restarts, and (d) starts the agent inside a per-lane Seatbelt profile that cannot reach the owner channel.

## Current workflow and baseline

From `docs/product/current-state.md` §2–§3 and `scripts/baseline/out/baseline.json`:

- Lanes are herdr panes supervised by a coordinator session that reads them by polling: `statusPolls.scheduledStatusCommands` = 637 scheduled status checks plus `statusPolls.ownerFreeTextProgressAsks` = 55 owner progress asks over 100 lanes (`statusPolls.allStatusChecksPerLane` = 6.92).
- Lane questions reach the owner only when the coordinator next looks: `eventsToNotice` median 2, p90 6, max 9 coordinator events before the answer (26 measured of `relays.answeredLaneQuestions` = 27).
- Agents run unsandboxed with the owner's full home directory; `credentials.credentialItemsTotal` = 13 credential-bearing items entered chats or agent histories.
- Nothing persists agent output independently of the pane; a crashed supervisor leaves no record of what the agent did.

## What Changes

- A **lane host** process per lane (same binary, `lane-host` subcommand), started detached in its own session, outside any sandbox, holding no owner capability.
- A per-lane **journal**: every agent message and every core-to-agent write is appended with an offset and connection epoch before it is forwarded; injected secret values and secret patterns are redacted before the write.
- **Acknowledged offsets** and exactly-once catch-up after a core restart; liveness probe for recovery.
- **Fenced outbound writes**: the lane host forwards a core write only with the current claim epoch and lane lease.
- A **lane sandbox profile generator** with the rule set measured by spike S4 (`spikes/s4-sandboxed-codex/REPORT.md`, verdict PASS): variant A (our lane profile is the only Seatbelt layer, Codex runs with `externalSandbox`, since Seatbelt cannot nest), Codex-home rules keyed on the codex real path pinned at lane start, trust-config write denies, an explicit Mach allowlist, git common-dir write rules, real paths only, explicit denies last; agent launch under `sandbox-exec` with the S4 lane environment.
- A **per-lane filtering proxy** run by the lane host outside the sandbox (host allowlist, chained to the owner's upstream proxy; no DNS inside the lane), because Seatbelt cannot filter hostnames.
- **`stopAllLaneHosts`** for uninstall: `setsid` lane hosts survive `bootout` of the core (S4), so `daemon-lifecycle` stops them explicitly.
- The lane's **`tt.sock` server** and the **`tt` client** (`tt report`, `tt ask`, `tt artifact`), generation-fenced, closed when the attempt is terminal.
- A **sandbox escalation probe** in `packages/testkit` and the INV-SEC-001 test suite against a real `sandbox-exec` profile: S4's 48 probes (44 denied, 4 allowed) plus the owner-command-over-`tt` check.

## Capabilities

### New Capabilities

- `lane-host`: the trusted per-lane process, its journal and acknowledged offsets, fenced writes, the per-lane sandbox profile and agent launch, the `tt.sock` server and `tt` client, and the escalation guarantees that keep lanes away from the owner channel.

### Modified Capabilities

None.

## Scope

In scope: owned paths `apps/core/src/lanes/**`, `apps/core/src/tt/**`, `packages/testkit/src/sandbox/**` (overview §11.2).

Non-goals:
- Deciding anything. The lane host relays and journals; it makes no authorization, completion or retry decision (those are `authorization`, `dispatch`, `decision-relay`).
- The core's socket listeners (owner socket and lane-host socket listener belong to `core-transport`); the owner socket's sandboxed-peer rejection belongs there too.
- Agent protocol semantics (`codex-adapter`), worktree creation and attempt state (`dispatch`), the verify sandbox (`verification`).
- An embedded terminal or PTY (RA1); human takeover opens the owner's terminal outside the sandbox.
- One launchd job per lane (rejected, overview §2.6.1).
- Sandboxing Claude Code, agy or omp (Slice 3: `adapter-claude`, `adapter-acp` reuse this profile and probe).

## Guardrails and human review points

- The lane profile is derived only from the owner's mandate (`authorization`) and fixed rules; a sandbox denial is reported in the evidence and never widened automatically. Widening goes to the owner as a `sandbox_widen` action.
- If a profile cannot be generated or validated, the agent is not started (fail closed) and the start failure is visible.
- Human checkpoints: the owner signs the S4 profile rules with step 05 (they are written into the spec); the owner confirms ending running lanes before uninstall stops them; the owner sees sandbox denials counted in the evidence bundle.

## Success criteria

- Every check of the escalation probe fails closed on every run (INV-SEC-001).
- Core restart terminates no lane; messages produced while the core was down are applied exactly once (INV-DISPATCH-007).
- Zero journal records forwarded before they were durably written; zero injected secret values on disk.
- A `tt.sock` accepts calls only for its lane and current attempt and is closed when the attempt is terminal (INV-DISPATCH-009).
- Measurable targets are in the spec's "Acceptance metrics" requirement.

## Security considerations

This change is the OS security boundary for Slice 1. R-A9 is closed for commands the agent runs: `CODEX_HOME` is readable only by the pinned codex binary and lane commands cannot exec codex (S4 "R-A9" table). Residual: the codex process itself can read its credential (a prompt-injected model could try Codex's own tools), and exfiltration is limited to the two allowlisted model hosts. New threat found by S4 and closed here: a lane planting trust config (`~/.codex/config.toml`, `hooks.json`, `AGENTS*.md`, rules, skills, plugins…) that the owner's own unsandboxed Codex sessions would later load. Known limits: injected credentials are readable by anything in the lane (R-A11); `objects/` in the git common dir is writable (a lane could delete shared objects); `sandbox-exec` is deprecated but shipping (R-A10). The lane host never receives the owner token. Secrets reach the lane host only in memory, for spawn environment and exact-value redaction.

## Risks

- Seatbelt cannot nest (S4: exit 71); the lane profile is the only boundary and Codex runs with `externalSandbox`. Any agent-side sandbox change must keep that shape.
- Lane survival (R-A5) was verified by S4 for `setsid` + `AbandonProcessGroup` under `launchctl kickstart -k`; not yet covered: a core restart during a running turn or pending approval with journal replay, two concurrent lanes, package registries in the allowlist, `LOCAL_PEERTOKEN` audit-token checks (task 7.2).
- Journal growth on long lanes (retention per overview Q15: keep all, compress after 30 days; out of scope here).

## Dependencies

- `protocol` (C0): lane-host wire schemas, `tt` command schemas, invariant registry entries.
- `core-store` (C1): `commit()`, receipts keyed by `(laneId, journalOffset)`, outbox claim epochs and leases, injected Clock/Scheduler/IdGen.
- **Added versus overview §11.2:** `credentials` (C3, batch 1.1, so the batch order is unchanged) for the redaction applied before journaling (overview §2.12 requires the lane host to redact); `agent-adapters` (C2, batch 1.1) for the lane control port this change implements (`killCommandTree()`, `agentRealPath`).
- Spike S4 (done, PASS): the profile rules, Codex sandbox variant A, lane survival under `launchctl kickstart -k`, the 48-probe escalation suite (`spikes/s4-sandboxed-codex/REPORT.md`).
- Provided to `daemon-lifecycle` (C6, batch 1.3): `stopAllLaneHosts(controlDir)` for uninstall.
- Consumed later by `dispatch` (C11), `verification` (C12), `decision-relay` (C13), `codex-adapter` (C8, through the journal stream).
