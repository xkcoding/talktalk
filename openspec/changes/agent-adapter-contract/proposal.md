# Proposal

Stage: 05 (acceptance criteria). Slice 1, C2, batch 1.1. Awaiting owner sign-off; this change does not authorize implementation.

## Why

U1 and U2 need structured agent progress and correctly addressed decisions independently of each CLI dialect. A shared driver/instance/session contract and deterministic fakes make those boundaries testable before a real agent can act.

Serves `docs/product/vision.md` §4 P1, P3, P4, P5, P6, P7, P8; §5 U1/U2; §7 D-004, D-006, D-013. The current coordinator polls and relays messages into lanes: `scripts/baseline/out/baseline.json` records `lanes.total = 100`, `lanes.byAgent.codex = 98`, `statusPolls.manualPolls = 55`, `statusPolls.scheduledStatusCommands = 637`, and `relays.decisionRelays = 42`. These are workflow baselines, not measurements of this new contract.

## What Changes

- Specify driver discovery, versioned instances, attempt-bound sessions, capability and approval-coverage declarations.
- Normalize lifecycle, message, item, request, question, plan, usage, error and exit events with distinct `requestKey` and `itemId` identities.
- Provide in-process and stdio fake agents and a versioned NDJSON replay harness, replay-only by default.
- Require deterministic failure, cancellation and reconnect scenarios without contacting real agents.

Non-goals: implementing Codex/Claude/ACP dialects, authorization rules, persistence, lane spawning, task acceptance, UI, steering, fork or rollback.

## Capabilities

### New Capabilities

- `agent-adapters`: structured, capability-declaring agent sessions and deterministic contract testing.

### Modified Capabilities

None.

## Impact

Implementation owns only `apps/core/src/adapters/contract.ts` and `packages/testkit/src/agents/**`. Depends on `protocol` (C0); C8 and later adapters consume it. Shared wire IDs and invariant registration remain C0-owned; integration belongs to the consuming changes.

Guardrails and human checkpoints: owner sign-off locks this acceptance bar; unknown capabilities never become implicit permission; untested versions require recorded owner opt-in; all uncertain scope decisions are handed to `authorization` and ultimately the owner. No fake or replay path may invoke a real CLI, credentials or external service.

Success: all event variants and capability refusal paths pass the same contract suite in both fake modes; duplicate replay produces no new logical request; zero cross-attempt responses or hidden real-I/O fallbacks. `specs/agent-adapters/spec.md` defines denominators and invariant mappings. End-to-end reductions in polling and relays are measured by `slice1-acceptance`, not claimed by this foundation.

Security and risks: request IDs can collide between lanes, epochs, and string/number forms; scripts can falsely claim unsupported approval coverage; missing fixtures can accidentally trigger recording. Explicit identities, fail-closed modes and isolation address these risks. No new framework or governance edit is proposed.
