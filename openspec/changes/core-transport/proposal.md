# Proposal

Stage: 05 (acceptance criteria). Slice 1, C5, batch 1.2. Awaiting owner sign-off; no product code is authorized.

## Why

The shell needs current task and approval state without polling, while a sandboxed lane must never impersonate the owner. Separate authenticated Unix sockets and an atomic snapshot-to-live handoff provide that boundary across reconnects.

Serves `docs/product/vision.md` §4 P1, P3, P5, P6, P8; §5 U1/U2; §7 D-001, D-010, D-013; amended ADR 0001 §4. Today's coordinator wakes repeatedly to inspect lanes: `scripts/baseline/out/baseline.json` has `statusPolls.manualPolls = 55`, `statusPolls.scheduledStatusCommands = 637`, `statusPolls.allStatusChecksPerLane = 6.92`, and `relays.decisionRelays = 42`. This transport enables event-driven supervision; it does not alone prove reduced owner attention.

## What Changes

- Serve an owner Unix socket with directory/file modes, UID/PID checks, sandbox rejection and a dedicated token.
- Serve a separate lane-helper socket (the overview's lane-host socket) with per-lane host tokens and restricted ingress.
- Consume `protocol` schemas for version negotiation, commands/results, complete snapshots and ordered committed changes.
- Specify fresh-snapshot reconnect, race-free subscription, bounded buffering and typed failure paths.

Non-goals: loopback TCP/WebSocket, a WebView network client, Tauri bridge implementation, `tt.sock` serving, sandbox profile generation, daemon launch/repair, durable event-log replay, authorization decisions, or IM integration.

## Capabilities

### New Capabilities

- `core-transport`: authenticated local command ingress and snapshot/change subscriptions.

### Modified Capabilities

None.

## Impact

Implementation owns `apps/core/src/transport/**` only. Depends on `protocol` (C0) and `core-store` (C1). `shell-foundation` owns Tauri IPC → Rust → owner socket; `lane-host` owns sandboxing, journals and `tt.sock`; `daemon-lifecycle` owns startup/single-instance integration. C16 wires modules. S4 peer-check evidence is an integration gate, not a new same-batch code dependency.

Guardrails and human checkpoints: successful authentication identifies a principal; it never grants a wider mandate. Owner-sensitive commands still require the domain's current owner action and preconditions. Missing or ambiguous identity rejects before dispatch. There is no insecure listener fallback if Unix binding, peer inspection or authentication fails; the owner receives a typed repair condition.

Success: zero unauthorized commands/projection disclosures in the rejection matrix, zero lost committed rows at the snapshot/live boundary, no rolled-back rows emitted, and no duplicate effect after a lost command result. Metrics and faults are specified in the capability spec.

Security and risks: same UID alone is insufficient; paths can exceed macOS's 104-byte socket limit; a slow subscriber can exhaust memory; global sequence gaps do not necessarily mean missed subscribed changes. The design addresses these explicitly and keeps the approved no-loopback transport amendment unchanged.
