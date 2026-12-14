# Tasks: slice1-closed-loop-e2e (C16)

Owned paths: `apps/core/src/modules.ts`, `e2e/slice1/**` (including `core-entry.ts`, `failpoints.ts`, `fake-codex/`, `fake-forge/`, `shim/`, `journeys/`, `metrics/`, `real/`, `out/` gitignored). Tests of the harness and metrics code run under `bun test` with the isolation preload (ADR 0003 §2.4); compiled-core journeys run under Playwright WebKit and `bun run e2e:slice1`. Requires C6, C8, C12, C13, C14, C15 merged.

## 1. Module registration

- [ ] 1.1 Implement `buildModules(ports)` with dependency ordering, effect-executor uniqueness check, recovery before ready, fail-closed errors. Verify: `bun test apps/core/test/modules.test.ts` covers cycle, missing dependency, missing and duplicate executor, order, and "welcome never before recovery".
- [ ] 1.2 Confirm the lane-host subcommand loads no core module. Verify: `bun test apps/core/test/lane-host-boot.test.ts` inspects the module graph reachable from the subcommand.
- [ ] 1.3 Production entry builds with real ports; e2e flavour builds with fakes; the production binary has no control socket, failpoint names or fake ports. Verify: `bun run e2e:slice1:build` then `bun test e2e/slice1/test/flavour.test.ts` (INV-SLICE1-004).

## 2. Harness

- [ ] 2.1 Temp root allocator with the 104-byte socket check, control socket client, controllable clock, failpoint arming. Verify: `bun test e2e/slice1/test/harness.test.ts` (too-long path fails loudly, clock advance reaches the core, failpoint aborts the target).
- [ ] 2.2 Fixture repo and local bare remote with a `reference-transaction` hook log; change `add-greeting` with two command tasks, one prose, one `manual:`. Verify: `bun test e2e/slice1/test/fixture.test.ts` asserts `openspec validate add-greeting --strict` passes in the fixture and the hook log records pushes.
- [ ] 2.3 Fake forge command (`pr create`, `pr list`, `pr view`, settable CI and merged state; `pr merge` fails the run). Verify: `bun test e2e/slice1/test/fake-forge.test.ts` including that a merge call is recorded as a violation (INV-SLICE1-003).
- [ ] 2.4 Fake Codex scenario runner (writes files, emits documented message order, records responses with ids; reuses C2/C8 pieces). Verify: `bun test e2e/slice1/test/fake-codex.test.ts` replays the C8 transcripts and asserts the documented order `item/started`, request, `serverRequest/resolved`, `item/completed`.
- [ ] 2.5 Shell shim and frame logging; conformance with the C4 golden transcripts. Verify: `bun test e2e/slice1/test/shim-conformance.test.ts` replays the same transcripts through the shim and the C4 channel fake and compares downstream frames.
- [ ] 2.6 Canary credential injection and scanner (database, audit, outbox, journals, logs, frame log, notifications, PR body, DOM, storage). Verify: `bun test e2e/slice1/test/canary.test.ts` plants the canary in each location class and asserts the scanner reports it, and reports 0 on a clean fixture.
- [ ] 2.7 Metrics as pure functions over the logs (AM-1 to AM-11) with the definitions of design D5. Verify: `bun test e2e/slice1/test/metrics.test.ts` with hand-written logs per metric, one passing and one failing each (including status-interaction classification, events between request and card, duplicate external effects).

## 3. Journeys U1

- [ ] 3.1 U1 happy path with an automatic fix (dispatch to merge and cleanup). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts u1-happy`.
- [ ] 3.2 U1 rework limit and retry (two rounds, failed, generation 2). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts u1-rework-limit`.
- [ ] 3.3 U1 tamper and agent self-report (ready claim, deleted test, unproved checkbox, changed command, canary in diff). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts u1-tamper`.

## 4. Journeys U2 and failure

- [ ] 4.1 U2 approvals (one card, deny with note, two lanes same id, journal replay, allow for task, tier 3, cleared request, question, escalation probe). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts u2-approvals`.
- [ ] 4.2 Crash and restart (pending approval, mid-verification, between archive and push, messages while the core is down). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts crash-restart` and the journey asserts same lane-host pids before and after.
- [ ] 4.3 Unknown outcome (lane host lost before and after forward, archive unconfirmed, unclear external check, owner resolutions). Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts unknown-outcome`.
- [ ] 4.4 Notification counts with the window focused and hidden. Verify: `bunx playwright test -c e2e/slice1/playwright.config.ts notifications`.

## 5. Evidence outputs

- [ ] 5.1 Summary table, `metrics.json`, `metrics.md`, frames light and dark, audit excerpts, Playwright report. Verify: `bun run e2e:slice1` then `bun test e2e/slice1/test/outputs.test.ts` asserts every listed file exists and every frame name in the spec exists in both schemes.
- [ ] 5.2 Demo mode. Verify: `bun run e2e:slice1:demo --check` starts, serves the fixtures and exits 0 (a `--check` flag skips opening the browser); `manual:` the owner clicks through U1 once.

## 6. Real-Codex contract run

- [ ] 6.1 Opt-in harness: five scenarios, `not_exercised` handling, conformance comparison with the fake, redacted report. Verify: `bun test e2e/slice1/test/real-skip.test.ts` (without `TT_REAL_AGENTS=1` the run is skipped and exits 0; the comparison function fails on a differing sequence); the real run is `manual:` `TT_REAL_AGENTS=1 bun run e2e:slice1:real` by the lead, the summary is pasted in the PR. The lead's real-Codex run must also prove all three observations in the [C12 task 5.6 run plan](../u1-verify-finalize/RUN-PLAN.md). The lane reaches `awaiting_review` with matching `candidateSha`, `headSha`, `dirtyDigest` and `targetSha` from the pinned candidate through the evidence bundle. On a second attempt, owner cancellation stops the agent with zero subsequent agent-bound sends. The same live agent survives a mid-turn core `SIGKILL` and restart with exactly-once journal replay.
- [ ] 6.2 No foreign data reads by the harness. Verify: `bun run lint` is clean over `e2e/` (rule `talktalk/no-foreign-data-paths`).

## 7. Exit

- [ ] 7.1 Three consecutive CI runs. Verify: the CI workflow runs `bun run e2e:slice1` three times in sequence; paste the three summaries in the PR.
- [ ] 7.2 `manual:` the owner records in the PR: notification with the window closed, packaged-app smoke with 启动, frame gallery matches designs, metrics table accepted; then signs Slice 1 in `docs/process/stages.md` (the owner edits that file).
- [ ] 7.3 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast`; paste both outputs in the PR (AGENTS R6).

## 8. Notification activation acceptance (moved from C10)

- [ ] 8.1 Verify notification activation from C15 opens the needs-you queue with the oldest open item selected, leaves all items unchanged, and shows the empty state after all items are resolved. Verify: `bun run e2e:slice1 --grep notification-activation` through the assembled shell and fake helper activation port.
