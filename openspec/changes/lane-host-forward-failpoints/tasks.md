# Tasks

All tests run under the isolation preload (ADR 0003 §2.4): injected Clock/Scheduler, no wall clock,
no sleeps or polling loops, fake agents only. Tests are colocated as `*.test.ts` under
`apps/core/src/lanes/**` and name their invariant id in the test title. Red first (R11): every test
of group 2 is written and run against the unchanged code before group 3, and its failure is quoted
in the commit body and the PR. Paths touched: `apps/core/src/lanes/{endpoint/endpoint.ts,endpoint/pending.ts,endpoint/write.test.ts,frames.ts}`,
`apps/core/src/lanes/host/{agent.ts,forward-hooks.ts,
lane-host.ts,run.ts,entry.ts}`, their tests, `apps/core/src/lanes/testing/{host-entry.ts,
fake-agent.ts}` and this change directory. C6's `apps/core/src/main.ts` is not edited.

## 1. Artifacts

- [x] 1.1 Write proposal, design, the `lane-host` spec delta and tasks. Verify: `openspec validate lane-host-forward-failpoints --strict`

## 2. Red-first tests and test support

- [x] 2.1 Test support (design D5): the fake agent's `--recv-log <file>` option appends every stdin line synchronously before handling it and an EOF marker when stdin ends; the test lane-host entry reads an optional `launch.forwardFault` of `before` or `after`. Add a support test that a fake agent started with `--recv-log` records two written lines and the EOF marker in order. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "recv-log"`
- [x] 2.2 Crash tests (spec "Forward interruption points" scenarios one and two): with `forwardFault` set to `before`, then `after`, one write (R, 1) resolves `written: "unknown"` (D8), the endpoint emits `closed`, the receipt log holds 0, respectively exactly 1, copies of the line before its EOF marker, the reopened journal holds exactly one `out` record for (R, 1). C16 task 4.3 covers outbox recovery. Must fail before 3.2 (the fault is ignored, so the write resolves written). Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-OUTBOX-002"`
- [x] 2.3 Unit tests on the in-process host rig with recording hooks (spec scenarios "Refused write reaches no point", "Points see no content", "Stdin write fails after the first point", critical error "Forward before journal"): a stale-epoch write and an unavailable-journal write call no hook; a write whose line carries an injected secret calls each hook once with exactly the outbox id and claim epoch; a launcher whose stdin write throws calls only the first hook and the core receives the failed result; inside the first hook the journal already holds the `out` record. Must fail before 3.1 (no hook is ever called). Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-LANE-001|INV-LANE-002"`
- [x] 2.4 Production no-op tests (spec "Production never interrupts a forward", design D7): a lane host and a `runLaneHost` composition built without hooks hold the shared frozen no-op by identity; a recursive scan of production files in `apps/core/src/` finds neither `lane.before_forward` nor `lane.after_forward`; on macOS, the production entry driven in-process with an envelope from a reader returns a lane host holding the no-op, and one write through it reaches the stand-in agent once and is reported written once. Must fail before 3.3 (the entry takes no reader and returns nothing). Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts apps/core/src/lanes/host/entry.test.ts --test-name-pattern "INV-SLICE1-004"`

## 3. Implementation

- [x] 3.1 Add `apps/core/src/lanes/host/forward-hooks.ts` with the hook port and the frozen no-op (design D1); add the optional option and the resolved property to the lane host and call the two hooks at the positions of design D2. If the exactly-1 case of 2.2 ever shows 0 receipts, apply the design D3 fallback in the same task. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-LANE-001|INV-LANE-002" && bun test apps/core/src/lanes/host/writes.test.ts`
- [x] 3.2 Thread the hooks through the run composition and map `launch.forwardFault` to aborting hooks in the test lane-host entry only (design D4, D5). Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-OUTBOX-002|recv-log"`
- [x] 3.3 Add the trailing optional hooks parameter to the sandboxed composition; give the production entry an input reader defaulting to stdin, return the running lane host, and pass no hooks (design D4). Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts apps/core/src/lanes/host/entry.test.ts --test-name-pattern "INV-SLICE1-004" && bunx tsc -p apps/core/tsconfig.json --noEmit`
- [x] 3.4 Prove the new suite deterministic and the lane suites unchanged. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --rerun-each 10 && bun test apps/core/src/lanes apps/core/src/tt`

## 4. Review and gates

- [x] 4.1 Consumer confirmation (design Risks, second item). manual: the lead confirms that C16's e2e entry can compose the lane-host subcommand with hooks mapped from `lane.before_forward` and `lane.after_forward`, and can arm them in the lane-host process without edits to C7 or C11 paths; the answer is recorded under this task.
  - Lead confirmed via the owner on 2026-12-14 that C16 can own the e2e `lane-host` subcommand without further C7 or C11 edits. Pass hooks as the fifth argument of `startSandboxedLaneHost`, mapping `beforeForward` to `lane.before_forward` and `afterForward` to `lane.after_forward`. Arm the selected write inside that child via a control socket derived from `envelope.controlDir`.
  - Before the owner addition in D8, a temporary consumer probe exercised both mappings in separate sandboxed host runs. The unrelated write succeeded, the targeted write returned `no_lane_host`, and the recorded hit matched the host PID, outbox id and epoch in each run. C16 owns the full e2e journey.
- [x] 4.2 Final gate. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0; paste both outputs in the PR (AGENTS R6, R9).
  - Revalidated d6638efa after the independent re-review. All 26 strict checks and 103 targeted tests passed. The approved short-path copy matched tree c7374d90 and base 3c16f305. Three daemon tests required an empty ignored `target/` directory. After creating it, the full fast gate passed, including ten runs of all three changed test files. Both temporary copies were removed.
  - Revalidated ad5f5f9e after the deferred tt answer addition. All 26 strict checks passed. The fast gate passed on an identical short-path copy (tree 25201015, base 3c16f305), including the core suite and ten runs of the three changed test files. The copy was removed.
  - Revalidated 20868051 after review and the owner-approved endpoint addition. Strict validation passed all 26 items. The fast gate passed on an identical short-path copy (tree cd983291, base 3c16f305), including the core suite and ten runs of all three changed test files. The owner requested local commits only, so evidence is recorded locally.

## 5. Independent review fixes
- [x] 5.1 Scan production sources throughout `apps/core/src` and prove a planted name in `lanes/start.ts` fails the guard. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "production source"`
- [x] 5.2 Limit the crash test and spec to observable host loss and receipt counts at EOF. Assign the end-to-end resend check to C16 4.3. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-OUTBOX-002" && openspec validate lane-host-forward-failpoints --strict`
- [x] 5.3 Await backpressured agent stdin before the after hook and success reply. Verify large-line receipt at EOF and flush rejection with `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "INV-OUTBOX-002|flush"`.
- [x] 5.4 Make the resolved `LaneHost.forwardHooks` binding immutable at runtime. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "cannot replace"`.
- [x] 5.5 Align D5 with the test entry that aborts on any write reaching the configured hook. Verify: `grep -F "any write that reaches the selected hook" openspec/changes/lane-host-forward-failpoints/design.md && openspec validate lane-host-forward-failpoints --strict && bun test apps/core/src/lanes/host`.

## 6. Owner-approved scope addition (2026-12-14)

- [x] 6.1 Distinguish an unsent C7 endpoint write from a sent write lost before reply. Cover both closures and a confirmed write red-first, including both forward crashes. Leave C8/C13 owner routing and resend prevention to the downstream change. Verify: `openspec validate lane-host-forward-failpoints --strict && bun test apps/core/src/lanes/endpoint apps/core/src/lanes/host && bunx tsc -p apps/core/tsconfig.json --noEmit`.
- [x] 6.2 Lead addition to the owner-approved scope. Use `outcome_unknown` for lost write and deferred tt answer replies. Test disconnect before send, disconnect after send, and confirmed delivery red-first. Keep C8, C11 and C13 changes downstream. Verify: `openspec validate lane-host-forward-failpoints --strict && bun test apps/core/src/lanes/endpoint apps/core/src/lanes/host apps/core/src/lanes/tt-server && bunx tsc -p apps/core/tsconfig.json --noEmit`.

## 7. Independent re-review

- [x] 7.1 MED-1. Serialize writes per agent, preserve a definite refusal before acceptance and report uncertain flush failures as unknown. Reproduce two large writes to a blocked reader that exits after the first line. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts apps/core/src/lanes/host/writes.test.ts`.
- [x] 7.2 MED-3. Bind pending replies to the sending connection and test two lanes using identical write and delivery keys. Verify: `bun test apps/core/src/lanes/endpoint`.
- [x] 7.3 LOW-1. Distinguish the 512 KiB crash receipt check from the blocked-pipe tests in the test comment and design D3. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "padding bytes|blocked reader"`.
- [x] 7.4 LOW-2. Give the recursive production source guard an explicit CI timeout without retries. Verify: `bun test apps/core/src/lanes/host/forward-hooks.test.ts --test-name-pattern "production source" --rerun-each 10`.
