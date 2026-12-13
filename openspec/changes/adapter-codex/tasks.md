# Tasks

Implementation plan only. Apply requires owner step-05 sign-off and merged `agent-adapters` (C2); S4 passed (`spikes/s4-sandboxed-codex/REPORT.md`) and fixed the OD7 recipe and sandbox variant A. All C8 source, generated output, manifest, runners, tests, fixtures and local docs stay in `apps/core/src/adapters/codex/**`. No C0 registry, root CI/config, host, store or shell edits belong to C8.

Owner-approved scope exception, 2026-12-11: task 1.2 additionally owns the narrow generated-code policy changes in `.oxfmtrc.json`, `.oxlintrc.json`, `knip.jsonc`, `scripts/ratchet/metrics.ts` and `scripts/ratchet/metrics.test.ts`. Exclude only `apps/core/src/adapters/codex/generated/**` from format/lint/unused/line-length checks; retain type checking, suppression counting, complete-file drift comparison and all other source checks. Verify the boundary with `bun test scripts/ratchet/metrics.test.ts --randomize --rerun-each 10`. Root CI invocation remains outside this exception.

Ordinary tests use C2 fakes/replay, the isolation preload, synthetic credentials and injected Clock/Scheduler/IDs; no real agents, login files, Keychain, external network, sleeps/polling/retries or module mocks (ADR 0003 §2.4). Future paths below are planned verification commands. Explicit native/generator contract gates are separate from offline tests.

Owner-approved deviation, 2026-12-11: task 4.2 now additionally requires proof of actual in-lane command execution with a read-only thread and externalSandbox turn, and proof that a turn after thread/resume remains confined by the outer lane profile. The delegated lead verified both observations in run 20261213-8. The dated deferrals below describe earlier review rounds. The checkboxes and the latest evidence under 4.2 and 10.3 give current status. The owner accepts the prior 0.173.0 download once while recording the AGENTS.md N5 violation. Stop and ask before any future download or execution of a network-sourced executable or script, including reuse of the downloaded generator; this acceptance revision does not approve such actions.

## 1. Prerequisites, pin and schema

- [x] 1.1 Confirm the S4 recipe and variant this change implements (design "Launch isolation recipe"): verify `grep -n 'plugins._default.enabled=false' spikes/s4-sandboxed-codex/REPORT.md` matches and `grep -E 'INV-ADAPTER-00[1-5]' packages/protocol/invariants.json` lists all five ids; manual: lead checks the C2 interfaces exist on main.
- [x] 1.2 Add CODEX_VERSION, generator manifest, generated types using `--experimental` and complete-file-set drift runner, with pin/type-absence and add/change/delete negative tests; document pin maintenance locally. Verify: `bun test apps/core/src/adapters/codex/schema.test.ts --randomize --rerun-each 10`.
- [x] 1.3 Validate complete regeneration with the owner-installed 0.177.3 executable, schema generation only. Verify: `bun apps/core/src/adapters/codex/check-drift.ts --check --binary /opt/homebrew/bin/codex --generation-only`. PASS: 998 files, zero drift; deliberate extra-file control exited 1 with `deleted: 1` / `schema_drift`, then restored. Owner decision 2026-12-12 supersedes the prior manual prerequisite: local regeneration satisfies this task; CI wiring and its negative control remain C16 follow-up, not claimed delivered. No --version, agent, login or network invocation occurred. See SCHEMA-VERIFICATION.md.

- [x] 1.4 Repair the captured-schema gate discovered during task 3.4: read the complete file set with bounded concurrency without increasing timeouts or omitting files. Plan deviation: repeated full-gate runs exceeded the default 5-second test bound while reading 972 files serially. Verify: `bun test apps/core/src/adapters/codex/schema.test.ts --randomize --rerun-each 10` and `bun run check:fast`.

## 2. Transport, isolation and lifecycle

- [x] 2.1 Implement stdio request routing/handshake/framing with separate client/server ID tables, ID-zero/string-number cases and secret-safe errors; add replay fixtures and transport docs. Verify: `bun test apps/core/src/adapters/codex/transport.test.ts --randomize --rerun-each 10`.
- [x] 2.2 Implement the S4 launch recipe (fixed `-c` flags, per-server inline tables from an in-memory `codex mcp list --json` result, TOML key encoder, unknown transport → not ready), explicit env, `account/read` readiness and the isolation check (`hooks/list` empty; every paginated MCP entry toolless with null `serverInfo`) before and after thread start; add isolation sentinel, failure and forbidden-method tests (including `config/read`). Verify: `bun test apps/core/src/adapters/codex/isolation.test.ts --randomize --rerun-each 10`.
- [x] 2.3 Implement thread/turn/item/message/plan/usage mapping, explicit thread `sandbox: "read-only"`, turn `sandboxPolicy: externalSandbox`, and approval policy on every start/resume/turn (refuse `readableRoots`/`readOnlyAccess`/`workspaceWrite`), busy-send refusal and open-item tracking; add success/fail/interrupted fixtures. Verify: `bun test apps/core/src/adapters/codex/lifecycle.test.ts --randomize --rerun-each 10`.

## 3. Approval identity and recovery

- [x] 3.1 Implement persisted/reconstructable request mapping through injected ports, item-before-request correlation, multiple requests per item and missing-item fallback; add replay/dedup/epoch tests. Verify: `bun test apps/core/src/adapters/codex/requests.test.ts --randomize --rerun-each 10`.
- [x] 3.2 Implement answered/cleared/ambiguous resolution evidence and separate item outcomes, with current preconditions, host-write evidence, queued-clear and lost-write races; document the C13/C7 handoff. Verify: `bun test apps/core/src/adapters/codex/resolution.test.ts --randomize --rerun-each 10`.
- [x] 3.3 Implement accept/decline-only normal decision mapping, availableDecisions constraints on accept with decline always allowed, destination-specific network approvals, owner-only permission subsets/questions and isolation-broken MCP decline; add forbidden session/amendment and missing-port cases. Verify: `bun test apps/core/src/adapters/codex/decisions.test.ts --randomize --rerun-each 10`.
- [x] 3.4 Implement cancel (waiter registered first, turn/interrupt, `thread/backgroundTerminals/clean` with `experimentalApi`, lane-host tree kill fallback through the injected port), the S4 interrupt order (turn/completed before serverRequest/resolved, no item/completed), submission vs terminal evidence and explicit thread/resume with fresh epoch/reapplied isolation, live-host journal catch-up and no unknown resend; add cancellation/EOF/resume identity fixtures. Verify: `bun test apps/core/src/adapters/codex/recovery.test.ts --randomize --rerun-each 10`.

## 4. Contract evidence and delivery gates

- [x] 4.1 Complete every fixture family/variant in design.md, version headers/provenance, safe recording refusal and unknown-request scheduler bound; verify: `bun test apps/core/src/adapters/codex/replay.test.ts apps/core/src/adapters/codex/protocol-guard.test.ts apps/core/src/adapters/codex/record.test.ts --randomize --rerun-each 10`. Report passed/total variants and zero forbidden writes; missing fixtures fail offline.
- [x] 4.2 Add the adapter-local opt-in real-contract/record runner and documentation; manual: after explicit authorization, follow the supervised `contract-launcher.ts --check` and `--run` commands with the exact approval environment in `apps/core/src/adapters/codex/RUN-PLAN.md` for the S4 lane sandbox with the approved pinned CLI, verifying answered vs interrupted/cleared requests, command/file approval, interrupt/resume, zero startup/runtime hooks/MCP and retained login. Owner-approved deviation (2026-12-11): additionally prove (a) a command actually executes inside the lane with thread sandbox read-only and turn sandboxPolicy externalSandbox, using command-item completion/exit and its expected observable result; (b) a turn after thread/resume still obeys the outer lane profile, with successful in-lane execution and a denied owner-approved forbidden-target probe whose target remains unchanged. Record both results separately with resumed thread/epoch/profile evidence; schema, replay, RPC acceptance and prior S4 results are insufficient. Record approval lifetime observations for C13; no fabricated deadline, private-history read or raw credential capture. See the lead's PASS evidence in `apps/core/src/adapters/codex/REAL-CONTRACT.md` and the approved inputs in `RUN-PLAN.md`. No further run is authorized.

  Failed run evidence (lead's six-record journal review, recorded 2026-12-13) — process.started, outbound initialize, inbound initialize result (talktalk/0.177.3), lane.stopped with reason contract_close 5 ms later, remoteControl/status/changed, process.exited 0. No outbound initialized and no turn. Process exit 0 does not establish acceptance.

  Second failed run (20261213-2, lead's journal review) — initialize and initialized succeeded. Outbound config/read (id contract:provider) yielded the projected verdict `{"accepted":false,"fields":[]}`. The lane stopped with contract_close 1 ms later. No turn began. A fresh owner approval is required for any retry.

  Third failed run (20261213-3, lead's journal review) — initialize and initialized succeeded and config/read was accepted. No account/read response was observed within 1.8 s. A skills/changed notification triggered skills/list for the lane cwd. The matching entry reported 17 skills and 0 errors. The lane stopped with contract_close 1 ms later, before any turn. No skill source was identified by the counts.

  Fourth failed run (20261213-4, lead's journal review) — provider and account accepted, hooks 0, three lane skill checks with 0 entries, 8 MCP entries with no tools, null server info and safe runtime flags. Thread start succeeded. A settings snapshot arrived 3 ms after outbound turn/start lifecycle:8. The host stopped with contract_close 1 ms later, before the turn/start response. No item or execution evidence. This ordering alone does not prove the positive receipt time or that all settings matched.

  Fifth failed run (20261213-5, lead's journal review) — thread/start passed at t3391, post-thread discovery and pre-turn skills/list id 1 passed with zero skills. Outbound turn/start lifecycle:8 at t3437 preceded a settings notice at t3475. Its only flag was `shape:false`. The host stopped with contract_close at t3476, before the response at t3543. The flags do not establish the underlying settings values.

  Sixth failed run (20261213-6, lead's report) — all settings flags passed. The turn/start reply, completed user and agent messages and moderation metadata preceded a commandExecution start with the initial probe in a /bin/zsh -lc wrapper. The host stopped with contract_close 1.2 ms later, before its approval request arrived. No command completion or confinement evidence.
  Seventh failed run (20261213-7, lead's report) — the exact non-login initial command was approved, resolved and executed. Completion reported unifiedExecStartup, processId "90370", exit 0 and TT_CODEX_INITIAL_1773. The host stopped with contract_close 0.8 ms later. File, interruption, resume and confinement evidence were still outstanding after run 7.

  PASS (20261213-8, lead-supervised, codex-cli 0.177.3) — same thread and validated profile across both epochs. PID 46084 produced the initial marker with exit 0 and completed the exact approved file edit. Both approvals were answered. The sleep approval cleared without an answer, the item was declined and the turn interrupted. Cleanup succeeded and C7 killed PID 46365. Resumed PID 47067 in epoch 2 produced its marker with exit 0. The separate forbidden write failed with exit 1 and an OS permission denial. The lead verified the file bytes, unchanged sentinel digest and bytes, all three PIDs gone and a clean worktree. Four isolation checks passed with zero violations in every phase.

  Historical lead disposition, 2026-12-11 (superseded by owner 2026-12-12): C7 (`lane-host-sandbox`) was not merged, so the real host bridge is unavailable and the real-Codex acceptance run cannot happen in this change. Owner-approved deviation: defer the run until after C7 merges and obtain explicit owner authorization at that time. Task 4.2 remains unchecked; the required real observations are unchanged. Owner update 2026-12-12: C7 is merged at e8fe3bd; real-host.ts now supplies the bridge with fake-process coverage. RUN-PLAN.md is the concrete approval handoff. Second/fourth-review additions: the real run must record whether settings notifications arrive and all actual fields (R4-2), their order relative to positive turn/start write receipts (R4-3), and empty lane-cwd skills/list evidence under the exact -c recipe (R4-4), plus invalidation rescans. Current full real settings notices fail closed by design; non-empty startup skills fail readiness. See REAL-CONTRACT.md for the explicit checklist. Both `--check` and `--record` refuse a missing real host entry before importing a host or starting native work, even when other opt-in/approval inputs are present. Verify this offline boundary with `bun test apps/core/src/adapters/codex/contract.test.ts --randomize --rerun-each 10`.

- [x] 4.3 Run all owned offline tests and read-only invariant checks, and review schema/S4/real-contract evidence separately; verify: `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10`. Any required native/generator gate missing stays unrun/red rather than being counted as replay success.
- [x] 4.4 Run final repository gates and attach actual summaries; verify: `openspec validate --all --strict` and `bun run check:fast`. Scope remains C8-owned paths; no product acceptance with a red gate.

## 5. Owner-requested cross-review corrections (2026-12-11)

Reopened implementation tasks above are not accepted until the confirmed review defects are repaired. Tasks 1.3 and 4.2 retain their agreed integration deferrals. Every correction records a failing pre-fix assertion in its commit body.

- [x] 5.1 Reopen positively refused responses for a fresh owner decision without replaying an old effect. Verify: `bun test apps/core/src/adapters/codex/resolution.test.ts`.
- [x] 5.2 Implement the production AgentDriver, pinned executable/initialize version gate and approval coverage declarations. Verify: `bun test apps/core/src/adapters/codex/driver.test.ts`.
- [x] 5.3 Close interrupted turn items without inventing item completion, permit the next turn and correct interrupt fixtures. Verify: `bun test apps/core/src/adapters/codex/recovery.test.ts apps/core/src/adapters/codex/replay.test.ts`.
- [x] 5.4 Resolve answers by durable journal order, including receipts delivered after resolution processing. Verify: `bun test apps/core/src/adapters/codex/resolution.test.ts`.
- [x] 5.5 Redact streaming secrets across chunk boundaries before events and persistence. Verify: `bun test apps/core/src/adapters/codex/message-redaction.test.ts apps/core/src/adapters/codex/lifecycle.test.ts`.
- [x] 5.6 Reply to every live server request, validate session thread identity and contain protocol errors. Verify: `bun test apps/core/src/adapters/codex/session.test.ts apps/core/src/adapters/codex/isolation.test.ts apps/core/src/adapters/codex/requests.test.ts`.
- [x] 5.7 Drive production session/request/resolution/decision/recovery code from the real-contract harness. Verify: `bun test apps/core/src/adapters/codex/contract.test.ts`.
- [x] 5.8 Enable experimental initialization, reject runtime isolation signals and incomplete hooks/MCP evidence. Verify: `bun test apps/core/src/adapters/codex/isolation.test.ts apps/core/src/adapters/codex/transport.test.ts`.
- [x] 5.9 Delete the no-longer-needed downloaded CLI; run final offline and full repository gates. Verify: `test ! -e apps/core/src/adapters/codex/node_modules/.codex-pin-0.173.0`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD` and `openspec validate --all --strict`.
- [x] 5.10 Preserve the first resolution journal offset when duplicate notifications arrive before the host receipt. Review-4 follow-up: a duplicate must not turn an already late write into an answer. Verify: `bun test apps/core/src/adapters/codex/resolution.test.ts --randomize --rerun-each 10`.

## 6. Owner-requested second cross-review (2026-12-11)

Affected tasks are reopened until their end-to-end behavior is verified. Tasks 1.3 and 4.2 retain
only their previously agreed deferrals. Each fix first records a failing assertion, quoted in its commit.

- [x] 6.1 N1: preserve a transport request after a conclusive no-byte host refusal and correct recovery fixtures. Verify: `bun test apps/core/src/adapters/codex/transport.test.ts apps/core/src/adapters/codex/session.test.ts --rerun-each 10`.
- [x] 6.2 N2: compare settings updates with requested policy, refresh skills for the queried cwd and extend real acceptance. Verify: `bun test apps/core/src/adapters/codex/isolation-updates.test.ts apps/core/src/adapters/codex/isolation.test.ts --rerun-each 10`.
- [x] 6.3 N3: allow definitive item completion after an interrupted stamp and preserve running-command uncertainty. Verify: `bun test apps/core/src/adapters/codex/recovery.test.ts apps/core/src/adapters/codex/recovery-outcomes.test.ts apps/core/src/adapters/codex/resolution.test.ts --rerun-each 10`.
- [x] 6.4 N4: decline elicitation during lifecycle closure. Verify: `bun test apps/core/src/adapters/codex/session.test.ts --rerun-each 10`.
- [x] 6.5 N5: degrade bounded message redaction to explicit gaps, including restore losses. Verify: `bun test apps/core/src/adapters/codex/message-redaction.test.ts apps/core/src/adapters/codex/recovery.test.ts --rerun-each 10`.
- [x] 6.6 N6: close pending requests durably on session end and preserve queued journal ordering during rejection. Verify: `bun test apps/core/src/adapters/codex/session.test.ts --rerun-each 10`.
- [x] 6.7 N7: require driver-minted readiness at runtime/lifecycle boundaries and verify versions before inventory. Verify: `bun test apps/core/src/adapters/codex/driver.test.ts --rerun-each 10`.
- [x] 6.8 S8: recognize strictReviewRequired as an isolation violation. Verify: `bun test apps/core/src/adapters/codex/isolation.test.ts --rerun-each 10`.
- [x] 6.9 Re-run corrected replay, all owned tests, OpenSpec and repository gates; report exit codes. Verify: `bun test apps/core/src/adapters/codex --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.

- [x] 6.10 Complete the typed JournalRpc skills/list path found by N2 type verification. Verify: `bun run typecheck`.

## 7. Owner-requested third cross-review (2026-12-11)

Each correction records its pre-fix assertion in its commit. The owner explicitly authorizes
`bun install --cwd=design --frozen-lockfile` and design verification for this round; this does
not authorize a native Codex run. Tasks 1.3 and 4.2 retain their agreed deferrals.

- [x] 7.1 R3-1: bound unsupported request handling from frame arrival even while journal persistence or skills refresh is held. Verify: `bun test apps/core/src/adapters/codex/session.test.ts apps/core/src/adapters/codex/protocol-guard.test.ts --rerun-each 10`.
- [x] 7.2 R3-2: preserve response-attested settings across live restore and reject unrequested changes from the first notification. Verify: `bun test apps/core/src/adapters/codex/settings-fence.test.ts apps/core/src/adapters/codex/isolation-updates.test.ts apps/core/src/adapters/codex/recovery.test.ts --rerun-each 10`.
- [x] 7.3 R3-3: derive initial sandbox expectation from the thread response and transition only after written turn/start evidence. Verify: `bun test apps/core/src/adapters/codex/settings-fence.test.ts apps/core/src/adapters/codex/lifecycle.test.ts --rerun-each 10`.
- [x] 7.4 R3-4: require the same empty scoped skills evidence at startup, after thread creation and on invalidation. Verify: `bun test apps/core/src/adapters/codex/isolation.test.ts apps/core/src/adapters/codex/isolation-updates.test.ts --rerun-each 10`.
- [x] 7.5 Document the accepted trusted-host readiness boundary and actual settings/skills payload checks for deferred task 4.2. Verify: `openspec validate --all --strict`.
- [x] 7.6 Run repeated adapter tests, strict OpenSpec, fast/full gates with design verification enabled and committed; report exit codes. Verify: `bun install --cwd=design --frozen-lockfile`, `bun test adapters/codex --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.

- [x] 7.7 Correct the R3-1 fixture envelope narrowing found by full type verification. Verify: `bun run typecheck` and `bun test apps/core/src/adapters/codex/session.test.ts --rerun-each 10`.

Owner-approved R3-2 deviation, 2026-12-11: the pinned ThreadStartResponse lacks
  summary, personality and collaborationMode; ThreadResumeResponse lacks the first two.
  Persist fingerprints of every response-attested settings field (reasoningEffort maps to
  effort; thread.environments maps to environments), with explicit unknowns for missing
  fields. Never learn these from the first notification. A settings notice that cannot be
  fully verified fails closed, including after live restore. This may stop a native lane
  on its first complete settings notification; task 4.2 must establish compatibility and
  any future baseline source requires a reviewed follow-up, not guessed defaults.

## 8. Owner-requested fourth cross-review (2026-12-11)

Tasks 1.3 and 4.2 retain their agreed deferrals; no publication is authorized.

- [x] 8.1 R4-1: retain arrival-bounded rejection replies while publishing lifecycle errors after earlier queued frames, including held-store turn completion. Verify: `bun test apps/core/src/adapters/codex/session.test.ts apps/core/src/adapters/codex/driver.test.ts apps/core/src/adapters/codex/protocol-guard.test.ts --rerun-each 10`.
- [x] 8.2 Extend task 4.2 with explicit native settings-notification occurrence/fields, write-receipt ordering and empty startup skill evidence under the -c recipe. Verify: `openspec validate --all --strict`. Actual native observations remain in deferred task 4.2.
- [x] 8.3 Run adapter repeats, strict OpenSpec, fast/full gates including design:verify and committed; record exit codes. Verify: `bun test adapters/codex --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.

## 9. Owner-authorized C7 integration and installed pin (2026-12-12)

The owner explicitly authorizes a LOCAL rebase onto origin/main, superseding the prior no-rebase
instruction for this operation only. C7 is merged at e8fe3bd. No push is authorized. The installed
/opt/homebrew/bin/codex 0.177.3 is authorized only for schema/type generation, not --version,
inventory, agent, login, or network access. Real execution remains pending separate owner approval.
Task 1.3 may now be satisfied by local regeneration; CI wiring remains an integration follow-up.

- [x] 9.1 Rebase locally onto origin/main, preserving both sides of knip and LESSONS changes. Verify: `git merge-base --is-ancestor e8fe3bd HEAD` and `git diff origin/main -- knip.jsonc docs/agents/LESSONS.md`. Rebase completed without conflicts; all main entries plus the generated-code exception remain.
- [x] 9.2 Re-pin schema and offline fixtures to installed 0.177.3, review protocol differences and verify complete regeneration without any other Codex invocation. Verify: `bun test apps/core/src/adapters/codex/schema.test.ts apps/core/src/adapters/codex/driver.test.ts --rerun-each 10`; exact generation-only command recorded with task 1.3.
- [x] 9.3 Implement the real ContractHost using merged C7/store/credentials with offline fake-process tests for containment, fencing, persistence, cleanup and redaction. Verify: `bun test apps/core/src/adapters/codex/real-host.test.ts --rerun-each 10`. Do not run the real contract.
- [x] 9.4 Write a concrete RUN-PLAN.md with host/import hashes, executable/profile identity, exact commands, targets, network and Codex-owned writes. Verify: `bun apps/core/src/adapters/codex/run-plan.ts --check` (read-only; no executable launch). Manual owner approval and native execution remain task 4.2, unchecked.
- [x] 9.5 Run adapter repeats, strict OpenSpec, fast/full gates including design and committed; record actual exits. Verify: `bun test adapters/codex --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`.

- [x] 9.6 Correct synthetic replay header fingerprints exposed by the complete repeat gate after the pin bump. Verify: `bun test apps/core/src/adapters/codex/replay.test.ts --rerun-each 10`. Existing red assertion expected the 0.177.3 fingerprint but received the old 0.173.0 fingerprint; fixtures stay synthetic.

- [x] 9.7 Resolve full-gate hygiene findings in new bridge metadata/exports without changing scanner or line-count rules. Verify: `bun run knip`, `bun run ratchet`, and `bun apps/core/src/adapters/codex/run-plan.ts --check`.

## 10. Owner-requested fifth cross-review (2026-12-12)

Task 9.4 was reopened because the prior plan omitted required disclosures/preconditions; task 10.2 revalidates it after correction.
At this review, task 4.2 was still pending. Run 8 later passed. Section 11 supersedes the earlier one-run F4 decision.
No native run or push is authorized.

- [x] 10.1 F3: reduce discovery responses to nonsecret counts/flags before C7 journaling, preserving live isolation checks and pagination without persisting endpoint/path metadata. Verify: `bun test apps/core/src/adapters/codex/real-host-discovery.test.ts --rerun-each 10`; quote the red-first failure in the commit.
- [x] 10.2 F1/F2/F4-F7: repair RUN-PLAN approval scope, disclosures, owner preconditions and known C7 limitation; regenerate the import/profile attestation. Verify: `bun apps/core/src/adapters/codex/run-plan.ts --write`, `bun apps/core/src/adapters/codex/run-plan.ts --check` and `openspec validate --all --strict`. These commands never launch Codex.
- [x] 10.3 Run repeated adapter tests, strict OpenSpec, fast/full gates with design, and committed; record actual exits. Verify: `bun test adapters/codex --rerun-each 10`, `openspec validate --all --strict`, `bun run check:fast`, `bun run check`, `committed --config committed.toml origin/main..HEAD`. PASS on 2026-12-13 after the task 10.6 split. All five commands exited 0 in the listed order. Adapter repeats passed 7400/7400 (50 files, seed 1424811812). Strict OpenSpec passed 18/18. The fast gate repeated 56 changed test files and skipped only unchanged CSS. All 18 full steps passed, including Rust and design:verify. The first full attempt exited 1 solely on the file-length check. See `apps/core/src/adapters/codex/GATES.md` for both final tables and the first attempt. These results supersede the earlier resource-related failures in ROUND-5.md.

- [x] 10.4 Preserve malformed RPC envelope rejection through discovery minimization; follow-up found that dropping method/error could otherwise manufacture a valid response. Verify: `bun test apps/core/src/adapters/codex/real-host-discovery.test.ts --rerun-each 10`; quote the red assertion in the commit.

- [x] 10.5 Document the lead's one-run F4 decision and the owner's terminal precaution in RUN-PLAN.md. Verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and manual review of the current profile scope and separate approval for the later C7 profile.

- [x] 10.6 Resolve the two file-length failures exposed by 10.3 by separating acceptance and launch tests. Verify with `bun scripts/ratchet/run.ts --metric lines` and `bun test apps/core/src/adapters/codex/{contract,contract-acceptance,isolation,launch}.test.ts`. Preserve all test cases, assertions and limits.

## 11. Owner environment revision (2026-12-12)

The owner superseded the temporary F4 exception. Run 4.2 only after the C7 merge, fresh attestation and owner approval. No owner home edits. The lead subsequently requested the full 10.3 gate sequence after native acceptance.

- [x] 11.1 Chain the C7 CONNECT proxy to the explicit upstream and verify the pinned WebSocket host. Verify: `bun test apps/core/src/adapters/codex/contract-network.test.ts apps/core/src/lanes/proxy/proxy.test.ts apps/core/src/lanes/host/env.test.ts`.

- [x] 11.2 Configure reviewed phase deadlines independently with a 120 s default and reject invalid timers. Verify: `bun test apps/core/src/adapters/codex/contract.test.ts`.

- [x] 11.3 Isolate installed skills without owner edits. The owner-directed profile denial also touches `apps/core/src/lanes/profile/{input,render}.ts` to opt this contract into the rule on every launch. Verify: `bun test apps/core/src/adapters/codex/{contract,contract-network,isolation,real-host-discovery}.test.ts apps/core/src/lanes/profile/profile.test.ts` and `bun run typecheck apps/core/tsconfig.json`.

- [x] 11.4 Owner-approved contract-only effective provider check (2026-12-12). Once per epoch, lane cwd, includeLayers=false. Persist only allowlisted field names and verdicts, replace instruction paths with counts, keep ordinary config/read forbidden. Verify: `bun test apps/core/src/adapters/codex/{contract-provider,contract,transport,isolation}.test.ts` and `bun run typecheck apps/core/tsconfig.json`.

- [x] 11.5 Update the owner-environment approval plan and regenerate interim evidence. Verify: `bun apps/core/src/adapters/codex/run-plan.ts --write`, `bun apps/core/src/adapters/codex/run-plan.ts --check` and `openspec validate adapter-codex --strict`. All exit 0. The interim profile is not eligible for execution.

- [x] 11.6 Lead-approved deviation (2026-12-12): merge the reviewed local `fix/lane-profile-own-tty` at `26aae17` with --no-ff instead of waiting for origin/main. Retire F4 and bind the regenerated profile and attestation to the host's controlling terminal (none for this plan). Verify: `git merge-base --is-ancestor 26aae17 HEAD`, `bun test apps/core/src/adapters/codex/contract-network.test.ts apps/core/src/lanes/profile/profile.test.ts` and `bun apps/core/src/adapters/codex/run-plan.ts --check`. The terminal probes met 4/4 expectations and both mutation controls passed. Native execution remains under 4.2.

Lead correction to 11.6: the merge was replaced by eight cherry-picks to meet the commit gate. Use `git range-diff cfb7daf^..26aae17 4b785c4..e6ee141` (eight equivalent patches) in place of the ancestry check.

## 12. Approval plan review

- [x] 12.1 Require the exact custom provider name in the approved shape. Verify with `bun test apps/core/src/adapters/codex/contract-provider.test.ts` (15 passed).
- [x] 12.2 Supervise detached plan verification and contract execution. Test with `bun test apps/core/src/adapters/codex/contract-launcher.test.ts` using local fixtures only.
- [x] 12.3 Document the pinned command transport, refresh the approval inventory and verify with `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Manual: compare the linked source with the probe requirements.

## 13. Failed 4.2 handshake follow-up (2026-12-13)

- [x] 13.1 Reproduce the refusal with CodexTransport through the real C7 bridge and fix single-line framing. Verify with `bun test apps/core/src/adapters/codex/real-host.test.ts -t 'C7 bridge'`. Check agent stdin, distinct durable receipts, replay refusal and the next request. Other real-host comparisons use parsed fields or serialized values.
- [x] 13.2 Refresh the import attestation and approval plan after the failed attempt. Verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Preserve prior evidence and leave 4.2 open.

## 14. Failed 4.2 provider check follow-up (2026-12-13)

- [x] 14.1 Accept omitted or null layers only and audit provider, account and thread field presence against rust-v0.177.3 (see design). Verify with `bun test apps/core/src/adapters/codex/contract-provider.test.ts` (19 passed).
- [x] 14.2 Refresh the approval plan and attestation after 20261213-2. Verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. No native retry.

## 15. Discovery and skill isolation after run 20261213-3

- [x] 15.1 Preserve method-specific discovery pagination. Verify with `bun test apps/core/src/adapters/codex/{real-host-discovery,real-host,isolation}.test.ts`. Only MCP pages require nextCursor. The existing skills check correctly rejects 17 entries independently of cursor handling.
- [x] 15.2 Audit and close skill roots with contract profile denials and launch controls. Verify with `bun test apps/core/src/adapters/codex/{contract-skills,contract-network,isolation}.test.ts apps/core/src/lanes/profile/profile.test.ts` using synthetic roots only.
- [x] 15.3 Regenerate profile and approval hashes, update the handoff and verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Keep task 4.2 open.

## 16. Settings verification after run 20261213-4

- [x] 16.1 Verify complete settings snapshots against the current thread, response, pinned defaults and written policy. Cover drift and restore with `bun test apps/core/src/adapters/codex/{settings-fence,settings-snapshot,isolation-updates,lifecycle}.test.ts`.
- [x] 16.2 Journal only settings match flags through the contract host. Verify with `bun test apps/core/src/adapters/codex/{real-host-settings,real-host,contract}.test.ts`.
- [x] 16.3 Verify MCP startup filtering and tighten literal server name overrides under the pinned CLI parser. Verify with `bun test apps/core/src/adapters/codex/isolation.test.ts`.
- [x] 16.4 Refresh the run plan and hashes. Verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Leave native acceptance to the lead.

## 17. Notification envelopes after run 20261213-5

- [x] 17.1 Reproduce the run-5 sequence through ContractClient, production runtime and C7 with fake stdio. Verify start and resume, timestamp metadata and rejection of wider permissions with `bun test apps/core/src/adapters/codex/{contract-settings-stack,real-host-settings,settings-fence,settings-snapshot}.test.ts`.
- [x] 17.2 Audit every pinned notification, server request and probe response against production handlers. Verify the inventory and representative interleaving with `bun test apps/core/src/adapters/codex/{contract-frames,contract-settings-stack,contract,isolation,protocol-guard}.test.ts`.
- [x] 17.3 Regenerate hashes and handoff evidence. Check with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. The lead retains 4.2.

## 18. Owner-approved non-login probes after run 20261213-6 (2026-12-13)

- [x] 18.1 Disable login shells in both contract epochs and deny system and user zshenv reads, including compiled variants. Verify with `bun test apps/core/src/adapters/codex/{contract-shell,contract-skills,contract-network,isolation}.test.ts apps/core/src/lanes/profile/profile.test.ts`.
- [x] 18.2 Verify the fixed shell and exact action, item provenance and correlated approval for all four probes through ContractClient and C7 with fake stdio. Verify with `bun test apps/core/src/adapters/codex/{contract-commands,contract-settings-stack,contract}.test.ts`.
- [x] 18.3 Document the approved forms, update profile and import hashes, then verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Retain 4.2 for the lead.

## 19. Run 7 completion and remaining probe audit (2026-12-13)

- [x] 19.1 Bind unifiedExecStartup completion to the verified agent start. Replay run 7 and negative controls with `bun test apps/core/src/adapters/codex/{contract-completion,contract-commands}.test.ts`.
- [x] 19.2 Trace remaining probes against pinned sources and exercise predicted frames with `bun test apps/core/src/adapters/codex/{contract-remaining,contract-settings-stack,contract}.test.ts`.
- [x] 19.3 Refresh review artifacts and verify with `bun apps/core/src/adapters/codex/run-plan.ts --check` and `bun apps/core/src/adapters/codex/contract-launcher.ts --check`. Leave native acceptance with the lead.

## 20. Clean checkout regression (PR #21, run 49107089577)

- [x] 20.1 Create isolated test directories without a pre-existing adapter node_modules directory. Keep the fake bridge suites portable and the run 8 host unchanged. Verify with `bun test apps/core/src/adapters/codex/{real-host,contract-settings-stack,contract-commands,contract-remaining,contract-completion}.test.ts` and `bun run check:fast`.
