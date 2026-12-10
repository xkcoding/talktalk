# Tasks

Implementation plan only. Apply requires owner step-05 sign-off and merged `agent-adapters` (C2); S4 passed (`spikes/s4-sandboxed-codex/REPORT.md`) and fixed the OD7 recipe and sandbox variant A. All C8 source, generated output, manifest, runners, tests, fixtures and local docs stay in `apps/core/src/adapters/codex/**`. No C0 registry, root CI/config, host, store or shell edits belong to C8.

Ordinary tests use C2 fakes/replay, the isolation preload, synthetic credentials and injected Clock/Scheduler/IDs; no real agents, login files, Keychain, external network, sleeps/polling/retries or module mocks (ADR 0003 §2.4). Future paths below are planned verification commands. Explicit native/generator contract gates are separate from offline tests.

## 1. Prerequisites, pin and schema

- [ ] 1.1 Confirm the S4 recipe and variant this change implements (design "Launch isolation recipe"): verify `grep -n 'plugins._default.enabled=false' spikes/s4-sandboxed-codex/REPORT.md` matches and `grep -E 'INV-ADAPTER-00[1-5]' packages/protocol/invariants.json` lists all five ids; manual: lead checks the C2 interfaces exist on main.
- [ ] 1.2 Add CODEX_VERSION, generator manifest, generated types and complete-file-set drift runner, with pin/type-absence and add/change/delete negative tests; document pin maintenance locally. Verify: `bun test apps/core/src/adapters/codex/schema.test.ts --randomize --rerun-each 10`.
- [ ] 1.3 Validate regeneration against an explicitly supplied 0.173.0 generator without starting an agent; verify: `bun apps/core/src/adapters/codex/check-drift.ts --check --binary "$TT_CODEX_SCHEMA_BINARY"`. Missing binary/version mismatch is failure, never skip; manual: lead verifies the CI/pin-maintenance invocation is supplied by its owning integration change and includes a deliberate generated-file drift negative control, without C8 editing root CI.

## 2. Transport, isolation and lifecycle

- [ ] 2.1 Implement stdio request routing/handshake/framing with separate client/server ID tables, ID-zero/string-number cases and secret-safe errors; add replay fixtures and transport docs. Verify: `bun test apps/core/src/adapters/codex/transport.test.ts --randomize --rerun-each 10`.
- [ ] 2.2 Implement the S4 launch recipe (fixed `-c` flags, per-server inline tables from an in-memory `codex mcp list --json` result, TOML key encoder, unknown transport → not ready), explicit env, `account/read` readiness and the isolation check (`hooks/list` empty; every paginated MCP entry toolless with null `serverInfo`) before and after thread start; add isolation sentinel, failure and forbidden-method tests (including `config/read`). Verify: `bun test apps/core/src/adapters/codex/isolation.test.ts --randomize --rerun-each 10`.
- [ ] 2.3 Implement thread/turn/item/message/plan/usage mapping, explicit `externalSandbox` and approval policy on every start/resume/turn (refuse `readableRoots`/`readOnlyAccess`/`workspaceWrite`), busy-send refusal and open-item tracking; add success/fail/interrupted fixtures. Verify: `bun test apps/core/src/adapters/codex/lifecycle.test.ts --randomize --rerun-each 10`.

## 3. Approval identity and recovery

- [ ] 3.1 Implement persisted/reconstructable request mapping through injected ports, item-before-request correlation, multiple requests per item and missing-item fallback; add replay/dedup/epoch tests. Verify: `bun test apps/core/src/adapters/codex/requests.test.ts --randomize --rerun-each 10`.
- [ ] 3.2 Implement answered/cleared/ambiguous resolution evidence and separate item outcomes, with current preconditions, host-write evidence, queued-clear and lost-write races; document the C13/C7 handoff. Verify: `bun test apps/core/src/adapters/codex/resolution.test.ts --randomize --rerun-each 10`.
- [ ] 3.3 Implement accept/decline-only normal decision mapping, availableDecisions constraints on accept with decline always allowed, destination-specific network approvals, owner-only permission subsets/questions and isolation-broken MCP decline; add forbidden session/amendment and missing-port cases. Verify: `bun test apps/core/src/adapters/codex/decisions.test.ts --randomize --rerun-each 10`.
- [ ] 3.4 Implement cancel (waiter registered first, turn/interrupt, `thread/backgroundTerminals/clean` with `experimentalApi`, lane-host tree kill fallback through the injected port), the S4 interrupt order (turn/completed before serverRequest/resolved, no item/completed), submission vs terminal evidence and explicit thread/resume with fresh epoch/reapplied isolation, live-host journal catch-up and no unknown resend; add cancellation/EOF/resume identity fixtures. Verify: `bun test apps/core/src/adapters/codex/recovery.test.ts --randomize --rerun-each 10`.

## 4. Contract evidence and delivery gates

- [ ] 4.1 Complete every fixture family/variant in design.md, version headers/provenance, safe recording refusal and unknown-request scheduler bound; verify: `bun test apps/core/src/adapters/codex/replay.test.ts --randomize --rerun-each 10`. Report passed/total variants and zero forbidden writes; missing fixtures fail offline.
- [ ] 4.2 Add the adapter-local opt-in real-contract/record runner and documentation; manual: after explicit authorization, run `TT_REAL_AGENTS=1 bun apps/core/src/adapters/codex/contract-runner.ts --check` in the S4 lane sandbox with the approved pinned CLI, verifying answered vs interrupted/cleared requests, command/file approval, interrupt/resume, zero startup/runtime hooks/MCP and retained login. Record approval lifetime observations for C13; no fabricated deadline, private-history read or raw credential capture.
- [ ] 4.3 Run all owned offline tests and read-only invariant checks, and review schema/S4/real-contract evidence separately; verify: `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`. Any required native/generator gate missing stays unrun/red rather than being counted as replay success.
- [ ] 4.4 Run final repository gates and attach actual summaries; verify: `openspec validate --all --strict` and `bun run check:fast`. Scope remains C8-owned paths; no product acceptance with a red gate.
