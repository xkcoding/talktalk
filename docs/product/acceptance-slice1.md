# Slice 1 acceptance bar (step 05 sign-off)

- **Stage:** 05, acceptance criteria. This document and the 17 Slice 1 OpenSpec changes are what the owner signs.
- **Slice 1:** U1 + U2 closed loop with Codex as the first agent (overview §11, OD1, OD2).
- **Status:** **Signed by the owner 2026-12-10** — all P1 recommendations in §10 accepted (gaps G-13…G-18, S4 lane profile rules, step-07 targets ≤ 26% rework and ≤ 8% for three or more returns, exit rule, six journeys). The bar is locked (H1); changes to it need a new owner sign-off.
- **Baseline:** `scripts/baseline/out/baseline.json`, a 60-day window (2026-10-10 to 2026-12-10). Field paths below are cited as `B:<path>`.

## 1. Purpose and how sign-off locks the bar

`docs/process/stages.md` H1: acceptance criteria are written and locked before the build. Step 06 starts only after step 05 is signed off.

Signing means the owner accepts four things:

- **The specs.** All 17 changes under `openspec/changes/` (C0 to C16): their requirements, scenarios, critical errors, invariants and acceptance metrics, as validated by `openspec validate --all --strict`.
- **This document.** It is the readable summary of that bar, plus the open decisions in §10. Each decision is either answered at sign-off or explicitly deferred to the batch that needs it.
- **The registry gaps** G-13 to G-18 (§10, items 1 to 3).
- **The architecture changes recorded after the spikes:** overview §11.2 ownership, S4 and S5.

After sign-off, the bar changes only through an owner decision recorded in `docs/process/stages.md`; an agent's assessment never changes it (AGENTS.md R6). A spec change after sign-off is an OpenSpec change reviewed by the lead and approved by the owner. A vocabulary change goes through capability `protocol` (C0 "Protocol change control").

All targets are counts and rates, never human time (AGENTS.md R7).

## 2. Slice 1 exit bar

Source: `openspec/changes/slice1-closed-loop-e2e/specs/slice1-acceptance/spec.md` (C16).

### Golden journeys

They run on the compiled core, with a fake Codex replay, a fake forge and a temporary HOME.

| Journey | What it proves |
|---|---|
| U1 happy path with an automatic fix | Dispatch to done; the owner acts only on decisions, never polls; one fix round runs automatically |
| U1 rework limit and retry | Automatic fixing stops after 2 rounds; the owner sees one failed item; retry is an owner act that creates a new generation |
| U1 tamper and agent self-report | An agent claim never marks a task done; tampering is flagged for the owner |
| U2 approvals | Each request reaches the owner once, in context, and the answer returns to the right lane exactly once |
| Crash and restart | The core is killed at defined points; lanes survive; recovery neither duplicates nor loses effects |
| Unknown outcome | An ambiguous outcome is reported as unknown, never retried automatically, and resolved only by the owner |

Every journey also injects a canary credential and scans every artifact for it, and checks notifications.

### Exit rule (C16 "Slice 1 exit rule")

1. `bun run e2e:slice1` passes 3 consecutive times on the macOS CI runner with no retries, and `metrics.json` meets every target. Any flake is a failure.
2. `TT_REAL_AGENTS=1 bun run e2e:slice1:real` passes all five scenarios once per pinned Codex version.
3. The owner records four manual checks in the exit PR:
   - a real macOS notification appears with the window closed;
   - the packaged app shows 核心未运行 with 启动 when the core is stopped;
   - the frames match the approved designs;
   - the owner has read and accepted the metrics table.
4. `TT_INVARIANTS_REQUIRE_SLICE=1` invariant meta-test passes, so every Slice 1 invariant has a test.

### Acceptance metrics (AM-1 to AM-11)

| Id | Metric | Baseline | Target | Baseline field |
|---|---|---|---|---|
| AM-1 | Owner status interactions; scheduled status turns the owner must read | 55 progress asks; 637 scheduled checks; 6.92 checks per lane | 0; 0 | `B:statusPolls.manualPolls`, `B:statusPolls.scheduledStatusCommands`, `B:statusPolls.allStatusChecksPerLane` |
| AM-2 | Decision points shown as exactly one in-app item, delivered once and acknowledged; duplicate, wrong-lane and lost answers | 42 relayed by hand (0.43 per lane) | 100% shown once; 0 duplicate, wrong-lane or lost | `B:relays.decisionRelays`, `B:relays.decisionRelaysPerLane` |
| AM-3 | Seeded defects detected; automatic fix turns per attempt | 52 of 100 lanes returned; 137 verification returns; 16 lanes returned 3 or more times | 100% detected; at most 2; one owner item after the 2nd failed fix | `B:rework.allAgents.*`, `B:relays.verificationReturns` |
| AM-4 | `done` with an evidence bundle bound to the final candidate | independent share 0.87; 13 self-report only | 100%; 0 based on an agent report | `B:verification.independentShare`, `B:verification.selfReportOnly` |
| AM-5 | Owner acceptances per change; typed merge approvals; cleanup actions; leftover worktrees, branches and lane hosts | 38 merge approvals; 19 cleanup asks; 119 worktrees created, 115 removed | 1; 0; 0; 0 | `B:cleanup.ownerMergeApprovalsInDispatchSessions`, `B:cleanup.ownerCleanupAsks`, `B:lanes.herdr.worktree*` |
| AM-6 | In-scope actions asked of the owner; repeat asks of a granted action within a task | 25 repeat asks across lanes; 7 within a lane; 11 of 11 grants single-use | 0; 0; each distinct out-of-scope action asked once | `B:repeatedQuestions.repeatAsksAcrossLanes`, `B:repeatedQuestions.repeatAsksWithinSameLane`, `B:authorizations.oneShotGrants` |
| AM-7 | Core events between an agent request and its card | median 2, p90 6, max 9 | 0 | `B:eventsToNotice.*` |
| AM-8 | Cards and questions naming agent, lane, change id and exact action | not logged | 100% | — |
| AM-9 | Canary matches outside the agent's process environment | 13 credential-bearing items | 0 | `B:credentials.credentialItemsTotal` |
| AM-10 | Duplicate external effects; lost approvals; automatic retries of unknown outcomes | — | 0; 0; 0 | — |
| AM-11 | Notification candidates per event | — | one per `notify: true` event; 0 for progress events | — |

**Bar carried to the evals** (C16): steps 07 and 08 measure the same metrics on a frozen eval set built from real tasks (stages.md H2). The set is drawn from:

- `B:evalInventory.U1`: 96 changes replayable with a command grader, 98 lanes with a known outcome;
- `B:evalInventory.U2`: 27 answered lane questions and 15 coordinator notes.

The structural targets cannot be weakened: 100% independent verification, 0 owner status interactions, 0 duplicate or wrong-lane decisions. Rate targets are in §7.

## 3. Per-change acceptance metrics

Each change prints its counts and fails on a miss (the change's "Acceptance metrics" requirement).

| Change | Key metric | Target |
|---|---|---|
| C0 `protocol-states-and-wire` | Parity problems between `status.json` and the protocol table; guard decisions matching the table | 0; 100% of ordered state pairs |
| C0 | Secret-typed fields outside the allowlist; non-`ping` frames from an idle client | 0; 0 |
| C1 `core-store-outbox` | Partial commits under fault injection after every statement; `once` re-executions over ≥ 1,000 crash runs | 0; 0 (and 0 lost `pending` effects) |
| C1 | Double claims or accepted stale-epoch results over ≥ 10,000 sequences; rows with changed preconditions superseded | 0; 100% |
| C2 `agent-adapter-contract` | Event variants exercised per fake mode; unexpected writes or real-I/O calls | 15 of 15; 0 |
| C3 `credentials-keychain` | Recall on the declared secret corpus; false positives on the benign set; canaries in any sink; unauthorized injections | 100%; 0; 0; 0 |
| C4 `shell-foundation` | `StatusKey` × placement pairs rendered and baselined (light, dark, reduced motion) | 100% |
| C4 | Duplicated or lost commands over ≥ 50 flap sequences; refresh or poll controls | 0; 0 |
| C5 `core-transport` | Unauthorized deliveries; missing or rolled-back rows; duplicate effects across reconnects (15 concurrent lane identities) | 0; 0; 0 |
| C6 `core-daemon-lifecycle` | Plist writes over 40 cycles; serving processes over 20 trials; lane stand-ins alive across restarts | 0; exactly 1 in 20 of 20; 3 of 3 in 4 of 4 |
| C6 | SIGKILL repairs without owner action | 5 of 5 |
| C7 `lane-host-sandbox` | Escalation suite (48 S4 probes plus the `tt` owner-command check) | 49 of 49 on every run |
| C7 | Journal records lost or duplicated when the core is killed at every offset; lanes ended by a core restart | 0; 0 |
| C8 `adapter-codex` | Replay cases passing; forbidden outbound methods or decisions; generated schema drift | 100%; 0; none |
| C9 `authz-mandates` | S5 actions allowed; keychain/credential grants classified tier 3 | 0; 5 of 5 |
| C9 | Injected classifier faults routed to the owner; repeat owner items within a task after a grant | 100%; 0 (baseline 7) |
| C10 `attention-notifications` | Of 27 historical lane questions: items opened in the same commit; second items | 27 of 27 (events to notice 0, baseline median 2); 0 |
| C10 | Notification candidates equal `notify: true` entries; suppression decided in the core | exact; 100 of 100 sequences |
| C11 `u1-dispatch-lanes` | Stale events applied over ≥ 10,000 fuzzed events; sends after a committed cancel | 0; 0 |
| C11 | Fix turns beyond `min(maxFixRounds, 2)`; verifications on a non-quiescent worktree | 0; 0 |
| C12 `u1-verify-finalize` | False passes; seeded tamper classes flagged; unmarked tasks reported as passed | 0; 7 of 7; 0 |
| C12 | `awaiting_review` states with a core-produced bundle; typed merge approvals and cleanup requests | 100%; 0 (baseline 38 and 19) |
| C13 `u2-decision-relay` | Decisions relayed by hand; duplicate owner items; misrouted answers | 0 (baseline 42); 0; 0 |
| C13 | Answers delivered and acknowledged or visibly failed | 100% |
| C14 `shell-lanes-approvals` | Refresh or poll controls on any surface; attention kinds with an answer path | 0; 7 of 7 |
| C14 | Cards per request delivered 3 times | exactly 1 (baseline 7 repeats within a lane) |
| C15 `notify-when-shell-closed` | Correct attribution; frontmost app changed; windows or Dock tiles; prompts after first approval; duplicates (20 trials each) | 20 of 20; 0; 0; 0; 0 |
| C15 | Product permission rows; warm post latency median | 1; ≤ 1.5 × S5 direct-exec median (194 ms authorized self-signed, 149 ms provisional ad hoc) |
| C16 `slice1-closed-loop-e2e` | AM-1 to AM-11 (§2) | as listed |

## 4. Critical errors that must never happen

Deduplicated across the 17 specs. Each has a test named with its invariant id that fails the run. The "Owner" column is the change that registers the invariant; others re-assert it.

| Critical error | Owner | Invariant(s) |
|---|---|---|
| A task becomes `done` without a core-produced passing bundle for the current candidate, an owner acceptance and a confirmed merge | C11 (also C12, C16) | INV-DISPATCH-001 |
| An agent message moves a task to `verifying`, `awaiting_review` or `done` | C11 | INV-DISPATCH-001, INV-DISPATCH-012 |
| A `once` effect with an unknown result is executed again without an owner command, or an unknown outcome is guessed or retried automatically | C1 (also C11, C16) | INV-OUTBOX-002 |
| A partial commit, an effect before its commit, or rows from a rolled-back transaction published | C1 | INV-STORE-001, INV-OUTBOX-001, INV-STORE-005 |
| Two live claims of one outbox row, a stale-epoch result applied, or an effect sent after its preconditions changed | C1 | INV-OUTBOX-003, INV-OUTBOX-004 |
| An audit row changed, deleted or skipped; a database opened or auto-repaired after a failed integrity check | C1 | INV-STORE-008, INV-STORE-009 |
| A lane process reads the control directory, owner token or DB, connects to the owner or lane-host socket, or gets an owner command executed through `tt` | C7 (also C0, C5, C16) | INV-SEC-001 |
| A lane command reads the Codex credential, or a lane plants trust config in `~/.codex` | C7 | INV-SEC-001 |
| An agent runs outside its lane profile | C7 | INV-LANE-003 |
| An agent message forwarded before it is journaled, lost, or applied twice after a core restart; a lane ended by a core restart or a core operation | C7 (also C6, C11) | INV-LANE-001, INV-DISPATCH-007, INV-DAEMON-004 |
| A stale-generation, wrong-attempt or cross-lane event or `tt` call applied; a stale write forwarded to the agent | C11, C7 | INV-DISPATCH-002, INV-DISPATCH-009, INV-LANE-002 |
| A send reaches the agent after a committed cancel or retry; an agent write bypasses the outbox | C11 | INV-DISPATCH-003, INV-DISPATCH-010 |
| Two active attempts or lanes for one change; an attempt not created by the owner | C11 | INV-DISPATCH-008, INV-DISPATCH-004 |
| More fix turns than `min(maxFixRounds, 2)`; work continuing past a budget; a mandate budget above the bound | C11, C9 | INV-DISPATCH-006, INV-DISPATCH-014, INV-AUTHZ-011 |
| Verification of a non-quiescent worktree, or a final action after `headSha`/`dirtyDigest` changed | C11 | INV-DISPATCH-005 |
| Dispatch of an uncommitted or invalid change; a lane started without a mandate | C11, C9 | INV-DISPATCH-013, INV-AUTHZ-003 |
| An S5-class action allowed by a rule or grant; "Allow for task" offered or accepted on tier 3; `acceptForSession` or an exec-policy amendment sent to Codex | C9 (also C13, C14) | INV-AUTHZ-001, INV-ADAPTER-004, INV-SURFACE-002 |
| An interpreter or script allowed by prefix or with a stale content digest | C9 | INV-AUTHZ-002 |
| A classification error, unknown action or exception becomes an allow | C9 | INV-AUTHZ-004 |
| A mandate widened by anything but an owner decision | C9 | INV-AUTHZ-003 |
| An action class the adapter cannot gate shown as gated | C9 | INV-AUTHZ-008 |
| One agent request produces two owner-facing items or cards | C13 (also C10, C14) | INV-APPROVAL-001, INV-ATTN-002, INV-SURFACE-006 |
| An answer delivered to a stale origin, the wrong lane or a cleared request | C13 (also C10) | INV-APPROVAL-002, INV-ATTN-004 |
| An undeliverable decision resent without the owner | C13 (also C14) | INV-APPROVAL-003, INV-SURFACE-004 |
| A decision lost, or left lingering after its request ended | C13 | INV-APPROVAL-005, INV-APPROVAL-006 |
| An allow, deny or escalation without an audit row naming the decider | C13 | INV-APPROVAL-004 |
| A needs-owner state without an open item; an attempt waiting on the owner silently | C10 (also C11) | INV-ATTN-003 |
| Rail, dock and query counts disagree | C10 | INV-ATTN-001 |
| A notification with agent text or a secret, for a `notify: false` state, or repeated for one `(entity, id, state, since)` | C10 (also C15) | INV-NOTIFY-001, -002, -003, -004, -006 |
| A notification dropped silently when permission is denied or undecided | C15 | INV-CLOSED-003 |
| The notifier holds owner capability; posting steals focus, shows a window or Dock tile, or prompts from the background | C15 | INV-CLOSED-001, INV-CLOSED-002 |
| A secret value in a state row, audit row, outbox payload, journal, log, wire message, notification, DOM, argv or worktree; a secret given to a lane that the mandate does not list, or to verification | C3 (also C0, C7, C11, C14, C16) | INV-CRED-001, INV-CRED-003, INV-CRED-004, INV-PROTOCOL-006, INV-LANE-004, INV-DISPATCH-011, INV-SURFACE-005 |
| talktalk code opens another app's or agent's data directory | C3 | INV-CRED-002 |
| Verification uses credentials or network after prepare, writes outside its sandbox, or counts a `manual:` or unmarked task as checked | C12 | INV-VERIFY-001 |
| The agent replaces or weakens the checks that verification runs | C12 | INV-VERIFY-003, INV-VERIFY-004 |
| A force push, hook execution, push of any ref other than the lane branch, or remote ref deletion | C12 | INV-FINAL-002 |
| A worktree removed before a confirmed merge or owner discard; talktalk calls merge | C12, C16 | INV-FINAL-001, INV-SLICE1-003 |
| A state, transition or reason not in the table; `status.json` and the table disagree; a frame applied without decoding; one intent sent under two command ids | C0 (also C4) | INV-PROTOCOL-001, -003, -005, -007, INV-SHELL-002 |
| Owner impersonation, an insecure fallback listener, or the token reaching the WebView | C5, C4 | INV-TRANSPORT-001, INV-TRANSPORT-003, INV-SHELL-001 |
| A reconnecting client misses a change at the snapshot boundary | C5 | INV-TRANSPORT-002 |
| Codex adapter answers the wrong request, inherits owner hooks or MCP servers, calls a forbidden method, or falls back to an unsupported sandbox | C8 | INV-ADAPTER-001 to INV-ADAPTER-005 |
| A missing permission mode emulated; implicit real I/O in tests | C2 | INV-CONTRACT-001, -002, INV-FAKEAGENT-001, -002 |
| Plist rewritten without a change; two serving cores; foreign environment keys; a restart loop | C6 | INV-DAEMON-001, -002, -003, -005 |
| The shell shows an outcome the core did not report, shows stale data as live, or accepts what the owner was not shown | C14, C4 | INV-SURFACE-001, INV-SURFACE-003, INV-SHELL-003, INV-SHELL-004 |
| A journey touches the real HOME, Keychain, agent CLI or network; a metric computed from UI text | C16 | INV-SLICE1-001, INV-SLICE1-005 |

## 5. Human checkpoints

Where the owner decides, and nothing else may decide instead. Source: overview §2.7, §5, §6; C14 proposal "Guardrails"; C6, C7, C15 proposals.

| Checkpoint | Owner action | Where |
|---|---|---|
| Approval, tier 1–2 | Allow once, Allow for task (exact grant shown), Deny with note | Approval card (C13, C14) |
| Approval, tier 3 (irreversible, credential, trust config) and sandbox widening | Allow once or Deny only | Approval card |
| Agent question (Codex `requestUserInput`, `tt ask`) | Choose an option or type an answer; resend after `delivery_failed` | Question card (C13, C14; G-18) |
| Dispatch | Confirm the change, the agent instance, the template; first dispatch to a repo confirms the detected default checks (Q19) | Dispatch sheet (C11, C14) |
| Credential injection | Confirmed once per template at tier 3, listed on every dispatch sheet, revocable (Q18) | Template editor, dispatch sheet |
| Untested agent CLI version | Opt in to the detected version | Settings, dispatch sheet (C8, C14) |
| Acceptance | Review the evidence bundle; tick each `manual:` and "needs owner review" item; 验收 binds the candidate SHA | Review screen (C12, C14) |
| Merge | Merge the pull request on GitHub; talktalk never merges (OD4) | GitHub |
| CI failed after acceptance | Send back with the CI log (a fix turn outside the 2-round budget), or leave it (Q20) | Review `ci-failed` state |
| Send back, discard | Send back with a note; discard with confirmation | Review screen |
| Failed task | Retry (new generation) or discard; no automatic retry | Lanes board |
| Unknown outcome | View the record, mark the result (done / failed / review), or re-dispatch | Outcome-unknown item |
| Settings | Agent path and model, PATH (proposed list confirmed), proxy, repo templates, credentials (entered once, never shown) | Settings (C6, C14) |
| Notification permission | Grant during onboarding, requested from the shell, never from the background | Onboarding (C10, C15) |
| Uninstall with running lanes | Confirm that running lanes are stopped | Daemon lifecycle (C6) |
| Slice 1 exit | The four manual checks and the metrics table | Exit PR (C16) |

## 6. Entitlements and authorization scopes

**Mandate** (overview §2.7; C9):

- It is created in the same transaction as its task (INV-AUTHZ-003), from the owner's repo template at a given version.
- `scope`: the worktree, read and write paths, exec allow/deny, network hosts and methods, and the credential refs to inject. `externalEffects` is always empty: push, merge and send always go to the owner.
- `budget`: `maxTurns`, `maxFixRounds` ≤ 2 (a template may lower it, never raise it), wall clock.
- `grants[]` are appended only by owner decisions. Grants match exactly: the same argv and cwd, plus the content digest for interpreters. Prefix grants exist only for an allowlist of commands that do not execute other code (Q12).
- A mandate with intent `inferred` authorizes nothing until the owner confirms it.

**Pipeline** (no decision model, OD6):

1. Normalize.
2. Classify.
3. Any S5 reason or sandbox widening goes to the owner.
4. A match on a deny list or hard-deny rule is denied.
5. In scope, with an exact grant and no reasons, is allowed.
6. Everything else goes to the owner.

Classification errors go to the owner (INV-AUTHZ-004). Every decision has an audit row naming the rule id or the owner.

**Risk tiers and offers** (C0, C9): `scope` 1, `external` 2, `irreversible` 3, `credential` 3, `trust_config` 3 (G-3). Tiers 1–2 offer `allow_once`, `allow_for_task`, `deny`; tier 3 offers `allow_once`, `deny` only.

**S5 hard list** (C9 design D2; `docs/security.md` S5):

| Reason | Matches |
|---|---|
| external | any `git push`; `gh` write subcommands; non-GET/HEAD network; hosts outside the mandate; senders |
| irreversible | force pushes; remote ref deletion; `reset --hard`; `clean -f`; discarding unstaged work; stash drop; deletes outside write paths |
| credential | `security` CLI; credential files; credential refs; secrets in argv |
| trust_config | writes to `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.codex/`, `.agents/`, `.omp/`, `lefthook.yml`, `.github/workflows/`, `.git/hooks/`; `core.hooksPath`; Codex exec-policy amendments |

**Coverage gaps:** missing modes are never emulated. If an agent cannot gate an action class, the dispatch sheet shows the gap, the lane sandbox limits it, and verification checks the result (INV-AUTHZ-008).

**Lane sandbox** (C7; S4; overview §2.6.2):

- One generated Seatbelt profile per lane, applied outside Codex, with Codex set to `externalSandbox`. The profile denies by default, uses real paths only, and lists explicit denies last.
- **Allowed:** the worktree and lane tmp (read and write). In the git common dir, writes only to `objects/**`, this worktree's admin dir, and this branch's ref, lock and reflog.
- **Sockets and network:** only this lane's `tt.sock`; network only to the lane's filtering proxy (`chatgpt.com`, `auth.openai.com`, plus the mandate's hosts); no DNS. Mach services are an explicit list of 25.
- **Codex home:** usable only by the pinned codex binary. Lane commands cannot run codex themselves, and trust-config writes there are denied.
- **Denied:** the control directory and its sockets, other lanes, other agents' homes, `~/.ssh`, `~/.aws`, `~/.config` and the Keychains.
- **Environment:** built explicitly; nothing is inherited.

**Verify sandbox** (C12; overview §2.8.1):

- Runs on a clean checkout of the candidate, from the base `tasks.md` commands, with no credentials.
- Network is limited to the registry during prepare, and none after.
- External-effect checks never run automatically.

**Credential injection** (C3, C11; overview §2.12):

- Only refs listed in the mandate are injected, read from the Keychain at lane start and passed only in the agent's spawn environment.
- Values are redacted by exact match everywhere and never given to verification.
- Limit: anything in the lane can read an injected value (R-A11).

## 7. Step-07 eval targets proposed by the lanes

All are **owner to confirm** (§10, item 11). Source: `openspec/changes/u1-dispatch-lanes/specs/dispatch/spec.md` "Step-07 rework and evidence targets against the baseline" and "Step-07 supervision targets"; C16 proposal Q1; C12 "Owner-visible rework".

| Target | Proposed | Baseline | Status |
|---|---|---|---|
| Changes returned to the owner for rework (failed after automatic fix rounds, or sent back after review) | ≤ 26% | 52% (`B:rework.allAgents.rate`) | owner to confirm |
| Changes needing 3 or more returns | ≤ 8% | 16 of 100 (`B:rework.allAgents.returnedThreeOrMore`) | owner to confirm |
| Fix success: share of first code failures that pass within 2 fix rounds | measure the historical distribution at step 07 first; the owner signs a number before step 08 | not recorded in the baseline | owner to confirm the method |
| "Done" decided by an independent check | 100% | 0.87 (`B:verification.independentShare`) | structural (C16) |
| Owner progress asks per change; status turns to read; human-relayed verification returns | 0; 0; 0 | 0.55; 6.92; 137 | structural (C16) |
| `outcome_unknown` in fault-free runs | 0 | — | structural (C11) |

## 8. Spike conclusions

**S4: Codex in a lane sandbox** (`spikes/s4-sandboxed-codex/REPORT.md`, PASS, one criterion partial).

- Seatbelt cannot nest. Variant A is chosen: our lane profile outside, Codex `externalSandbox`. The planned inner-sandbox mitigation is gone, because `readableRoots` and `readOnlyAccess` are rejected by codex 0.173.0.
- New threat: with `~/.codex` writable, a lane could plant hooks, MCP servers or `AGENTS.md` for the owner's own Codex. Closed by the Codex-home rules, which also deny the credential to lane commands (R-A9).
- 48 of 48 escalation probes failed closed. The owner-socket peer check (`LOCAL_PEERPID` + `sandbox_check`) works.
- The lane host survives `launchctl kickstart -k` with `setsid` or `AbandonProcessGroup`; both are used. It also survives `bootout`, so uninstall stops lane hosts explicitly (C6). Q16 is verified.
- Cancel needs `turn/interrupt` + `thread/backgroundTerminals/clean`, with a tree-kill fallback.
  - With an approval pending, the turn completes before the request clears, and the item gets no `item/completed`.
  - `decline` is always allowed, even though it is absent from `availableDecisions`.
- The OD7 isolation recipe needs one inline table per MCP server. `mcpServerStatus/list` cannot be emptied, so the check is "no tools and `serverInfo == null`".
- Not covered:
  - core restart mid-turn with journal replay;
  - two concurrent lanes;
  - registry hosts through the proxy;
  - token refresh;
  - `LOCAL_PEERTOKEN`.

  These are C7 task 7.2 (§10, item 34).

**S5: notifications with the shell closed** (`spikes/s5-closed-shell-notify/REPORT.md`, PASS for both options).

- Option (d) is chosen: a notifier helper app in the bundle, exec'd directly by the core.
  - Fastest: 149–194 ms warm to `usernoted`.
  - No Dock tile and one permission row.
  - It is the only poster, also while the shell is open.
- Notification suppression moves to the core: the shell reports focus and visible items in `presence` frames.
- `add()` succeeds silently when permission is denied. The helper checks authorization and exits with a distinct code, and the shell shows an in-app banner.
- The first permission prompt blocks for minutes, so it is requested from the shell during onboarding.
- Fallback (b), a hidden Tauri shell (~0.4–0.5 s, Dock tile), is used only if nested placement fails (C15 task 1.1).
- Not covered: banner click relaunch, nested placement, Focus modes, notarized builds. These are C15 tasks 1.1–1.2.

## 9. Design D1 screens

Drawn in commit 4c486dc under `design/screens/`; prototypes under `design/prototypes/heroui/`. All six D1 screens are **drawn, awaiting owner approval** (G1; C14 depends on D1).

| Screen | Covers | State |
|---|---|---|
| `lanes-board` | Live lanes by priority, title capsule, today's ended tasks, first-use and empty states, shared rules | drawn, awaiting approval |
| `needs-you` | Needs-you section, ordering, question card (G-18 states), real approval card | drawn, awaiting approval |
| `lane-detail` | Timeline of steps and fix rounds, mandate, approvals and questions in context, open lane, cancel | drawn, awaiting approval |
| `review` | Checklist with needs-owner-review and manual flags, evidence, tamper flags, accept, send back, finalize, `awaiting_merge`, CI failed | drawn, awaiting approval |
| `outcome-unknown` | Unknown-outcome item, reasons, 查看记录 / 标记结果 / 重新派发 | drawn, awaiting approval |
| `settings` | Coding agents (readiness, untested opt-in), repo templates, credentials (Keychain states) | drawn, awaiting approval |
| `approval-card`, `conversation` | Approved before D1 (overview §11) | approved |

## 10. Owner decisions needed

**Priority key:**

- **P1:** answer at sign-off; it fixes the vocabulary or the bar and blocks batch 1.0/1.1.
- **P2:** answer before the affected change's batch starts.
- **P3:** can wait until apply or review of the affected change.

Recommendations are the lane's, unless the consistency pass of 2026-12-10 changed them (marked "pass").

### P1

| # | Question | Options | Recommendation | Affects |
|---|---|---|---|---|
| 1 | Confirm gaps G-13 to G-17: `approval.sending → superseded`; the G-14 task transitions; `awaiting_merge.ci_failed`; `blocked.remote_diverged`; `core.disconnected.version_mismatch` | approve all / approve some / reject | Approve all (overview §12.3; C0 proposal) | C0, C4, C11, C12, C13, C14 |
| 2 | G-18: entity `question` (`pending`, `sending`, `answered`, `superseded` (`task_ended`, `cleared`), `delivery_failed` (`agent_disconnected`)), plus row/topic `questions` | approve / reject: questions fall back to `task.blocked(owner_input)` and the card loses sending, answered and failed (C10 design Q2) | Approve. Pass: adds `cleared` and `sending → superseded` beyond D1's proposal, because Codex clears pending questions on interrupt | C0, C10, C13, C14 |
| 3 | `queued → outcome_unknown` with reason `setup_unconfirmed` (lane setup crashed and the worktree probe is inconclusive) | approve as part of G-14 / reject: setup crashes go to `failed(agent_start)` | Approve (pass): P5, never re-create automatically | C0, C11 |
| 4 | Labels, glyphs and reason copy of the added states (C0 design D3); narrowed meaning of `lost_contact` vs `lane_host_lost` (C0 D12) | approve / edit | Approve | C0, C4, C14 |
| 5 | `credential.set` as the single owner-channel message that carries a secret value (exception to INV-CRED-001's refs-only wire rule) | accept / reject: credential entry moves to Keychain Access, settings only lists states (C14 Q2) | Accept: the alternative puts a second Keychain caller outside `credentials` | C0, C3, C14 |
| 6 | New C0 wire surface: `presence{focused, visible}` frame, read-only `settings.notificationPermission`, command `question.resend` (catalogue 25) | accept / reject: suppression stays in the shell, contradicting S5's single poster | Accept (pass, from S5) | C0, C10, C14, C15 |
| 7 | Pending-invariant rule: an untested invariant is "pending" until its owning change is archived, then a failure. This is in tension with ADR 0003 §2.4 | accept / register only when the test lands / `status` flag per entry | Accept (C0 design D9) | C0, all Slice 1 changes |
| 8 | Ownership extensions and declared exceptions recorded in overview §11.2 (list below) | accept / reassign | Accept (pass) | C0, C4, C6, C10, C15, C16 |
| 9 | C6 now depends on C5 and C7 (`stopAllLaneHosts` for uninstall); batch order unchanged | accept / move uninstall lane-stop into C7 only | Accept (pass, S4) | C6, C7 |
| 10 | The S4 lane profile rules as written in C7 (the owner signs them with step 05, C7 proposal) | sign / request changes | Sign | C7, C8 |
| 11 | Step-07 targets: rework ≤ 26%, ≥ 3 returns ≤ 8% | confirm / change numbers | Confirm (C11 proposal) | C11, C12, C16, step 07 |
| 12 | Fix-success bar | sign a number now / measure the historical distribution at step 07, sign before step 08 | Measure first (C16 Q1) | C16, step 07–08 |
| 13 | Exit rule: 3 consecutive green CI runs, plus the real-Codex run once per pinned CLI version | confirm / fewer runs / real run optional | Confirm (C16 Q2) | C16 |
| 14 | Six golden journeys, more than "a few" (ADR 0003 §2.4) | accept six / merge U1 tamper into the happy path (five) | Accept six (C16 Q3) | C16 |
| 15 | Defects found by C16 are fixed in the owning change through a lead-reviewed follow-up, even after that change merged | confirm / fix inside C16 | Confirm (C16 Q4) | C16, all |

Item 8, declared exceptions:

- **C0:** also owns `design/system/{status,icons}.ts` (regenerated only), the parity hook in `design/scripts/status.ts`, the `states.md` §6.2 mirror rows and `bun.lock` (`fast-check`).
- **C4:** owns `main.rs`, `tauri.conf.json`, `capabilities/**`, `apps/shell/src/{icons,theme}/**` and the scan-root line in `design/scripts/lint.ts`. C6 and C15 each add one line or entry, which are the declared exceptions.
- **C6:** owns `apps/core/src/daemon/**` and the `modules.ts` stub, which is handed over to C16.
- **C15:** owns `apps/notifier/**`, `apps/core/src/attention/closed-shell/**` (carved out of C10's `attention/**`) and `apps/shell/src-tauri/src/notifier/**`, plus its root `Cargo.toml` member line and `Cargo.lock` entries.

### P2

| # | Question | Options | Recommendation | Affects |
|---|---|---|---|---|
| 16 | Approve the six D1 screens (G1) | approve / request changes per screen | Approve, with the answers below | C14 (batch 1.2) |
| 17 | Lanes-board first-use action. D1 drew none ("dispatch starts in a conversation"), but conversations are Slice 2 and C14's spec allows one primary action 派发 | no action / `去对话里派发` / `派发` opening the dispatch sheet | `派发`, opening the Slice 1 dispatch sheet (pass: D1 and C14 disagree; conversation is not in Slice 1) | C14, D1 lanes-board Q1 |
| 18 | Is a free-form (non-OpenSpec) dispatch in Slice 1? (DP-04 "or downgrade to free") | yes / no: a refused change shows its reason | No (C14 Q5) | C11, C14 |
| 19 | Approval default timeout per agent instance | none (no expiry) / a value per instance | None until C8's opt-in contract run measures Codex approval lifetimes; TTL stays a setting (C13; overview Q13) | C8, C13, C14 |
| 20 | Copy of `approval.expired.timeout` (the core declines on expiry) | keep 对方已停止等待 / 等待超时，已自动拒绝 | 等待超时，已自动拒绝 (C13 design) | C0 (`status.json` copy), C13 |
| 21 | Precedence of the S5 hard list over a template's deny list | hard list first: owner sees the action and can deny / deny first: fewer owner items | Hard list first; revisit with step-08 data (C9 design D1) | C9 |
| 22 | Merge identical parallel approval requests into one card? | one card per `requestKey` (C0 key `approval:<requestKey>`) / one card per `approval:<attemptId>:<actionDigest>`, one decision fanned out | One card per `requestKey` (pass: C13 aligned to C0 and overview §2.11) | C0, C13, C14 |
| 23 | Do `failed` tasks count in the needs-you badge? | yes / no, but still notify | No (C10 design Q1) | C10, C14 |
| 24 | Owner-approved runs of external-effect checks in Slice 1 | in Slice 1 / deferred: checklist item only | Deferred (C12 design Q4; 95 of 134 changes name a human step, `B:openspec.needingHumanStep`) | C12, C14 |
| 25 | Pull request draft or ready | ready, so CI runs, with per-repo override / draft | Ready, with the template override (C12 design Q5) | C9, C12, C14 |
| 26 | Must every needs-owner-review and `manual:` item be ticked before 验收, or is 验收 itself the confirmation? | per item / at accept | Per item. This matches C0 `task.accept{confirmedItemIds}` → `checklist_incomplete` (review Q3) | C0, C12, C14 |
| 27 | Keychain denied: banner (states.md, overview §2.12) or the inline block on credential rows (drawn) | banner / inline / both | Both: banner app-wide (states.md rule), inline block on the settings page (pass); one of the two documents updates its text | C14, `design/system/states.md` (settings Q3) |
| 28 | Untested CLI opt-in: once per version or per dispatch | once per version, flagged on the dispatch card (drawn) / per dispatch | Once per version (settings Q4) | C8, C14 |
| 29 | The core runs `open` for open-lane and open-PR, so the WebView has no opener capability | confirm / give the shell an opener | Confirm (C14 Q4) | C11, C12, C14 |
| 30 | Add a `counters.needs_owner` entry (cap 99) to `status.json` for the badge | add / keep the `tasks` formatting | Add. Counters are visual data, not compared by parity (lanes-board Q4) | C0, C14 |
| 31 | C4 frame: is the conversation prototype's title bar and rail the approved frame? | yes / the frame needs its own G1 screen | Yes (C4 Q3) | C4 (batch 1.1) |
| 32 | Pixel tolerance for product-vs-design baselines | 1% of pixels, one named constant / other | 1% (C4 Q4, design D8) | C4, C14 |
| 33 | The helper's `objc2` calls need `unsafe`; the root `Cargo.toml` sets `unsafe_code = "forbid"` | scoped `#[allow]` in one reviewed module / a vetted wrapper crate | Scoped allow in one module (C15 design Q1) | C15 (before task 2.1) |
| 34 | S4's "not covered" runs required before C7 is archived? (core restart mid-turn with journal replay, two concurrent lanes, registry hosts through the proxy, token refresh) | required / follow-up after Slice 1 | Required: they test INV-DISPATCH-007 and the proxy allowlist (C7 task 7.2) | C7, C16 |

### P3

| # | Question | Options | Recommendation | Affects |
|---|---|---|---|---|
| 35 | ↩ or ⌘↩ sends a question answer | ⌘↩ (now, same as the approval card) / ↩ like a chat composer | ⌘↩ (needs-you Q2) | C14 |
| 36 | Question receipts: also baseline the `sending`, `superseded`, `delivery_failed` card states (+6 baseline images) | yes / no | Yes, since G-18 adds these states (needs-you Q4) | C14, D1 |
| 37 | Checked boxes in ink instead of coral (keeps 验收 the only accent) | ink / HeroUI default coral | Ink (review Q2) | C14 |
| 38 | 重新派发 alert button: danger style (states.md rule) or neutral | danger / neutral | Danger, because the previous attempt may have run the external command (states.md rule; outcome-unknown Q3) | C14 |
| 39 | Poems for settings modules: confirm no poem for Agents; approve 仓库模板 · 工欲善其事 and 凭据 · 君子藏器于身 for voice.md §2 | approve / change | Approve (settings Q1–Q2, C14 Q1) | C14, `design/system/voice.md` |
| 40 | Approval-card keyboard set (⌘↩, ⌥⌘↩, ⌘⌫, ↩ in note, Space, Esc, arrows) | confirm / change | Confirm (C14 Q3) | C14 |
| 41 | Wording for "needs owner review" | 需你检查 (now) / 待你确认 / 需人工核对 | 需你检查 (review Q1) | C14 |
| 42 | Order in the needs-you section: approvals before questions even if older | approvals first (expiry) / by age | Approvals first (needs-you Q1) | C14 |
| 43 | Built-in "我不知道 / 你来决定" option on question cards | add / no | No: the owner answers in Slice 1 (Q7) | C13, C14 |
| 44 | `LOCAL_PEERTOKEN` audit-token check on the owner socket (pid-reuse race) | add / path denial + `LOCAL_PEERPID` + `sandbox_check` only | Path denial stays the primary boundary; add the audit-token check in C5 if the API is usable | C5, C7 |
| 45 | Notification click opening the needs-you queue (deep link), if C15 task 1.2 shows the shell cannot tell it was opened by a click | add a deep link / open at last view with the count | Decide after task 1.2 (C15 design) | C10, C15 |
| 46 | Fallback (b) hidden shell, if nested helper placement fails (C15 task 1.1) | (b) / another approach | Decide after task 1.1; apply stops until then (C15) | C15 |
| 47 | Whole lanes-board row opens lane detail (button stays as shortcut) | yes / button only | Yes (lanes-board Q2) | C14 |
| 48 | Repo filter on the lanes board in Slice 1 | yes / no | No | C14 |
| 49 | 今天结束 window | today / last 24 h / fixed count | Today (drawn; lanes-board Q6) | C14 |
| 50 | Lane detail: collapse finished trace groups by default | collapse / expanded | Collapse (lane-detail Q1) | C14 |
| 51 | Lane detail: show the agent's own summary messages or only structured steps | structured steps only / both | Structured steps only (P4; lane-detail Q2) | C14 |
| 52 | Paging older journal items | top skeleton / 显示更早的记录 button | Button (lane-detail Q3) | C14 |
| 53 | 取消任务 placement | title bar (now) / overflow menu | Title bar (lane-detail Q4) | C14 |
| 54 | After acceptance, collapse checklist and diff to one line each | collapse / keep | Collapse (review Q4) | C14 |
| 55 | Send back from `ci-failed`: skip owner items already confirmed | skip / re-confirm all | Re-confirm all, because the candidate changes and C0 binds acceptance to it (review Q5) | C12, C14 |
| 56 | Draw the infrastructure-error and partial-output rows, and `blocked · merge_conflict` during finalize, as baselines | draw / no | Draw (review Q6–Q7) | C14, D1 |
| 57 | ⌘↩ shortcut for 验收 on the review screen | yes / no | Yes (review Q8) | C14 |
| 58 | Outcome-unknown actions: all neutral, no accent | neutral / one primary | Neutral, with 重新派发 in danger (item 38; outcome-unknown Q1) | C14 |
| 59 | Default selection in 标记结果 | 失败 / none | None: the owner chooses (P5; outcome-unknown Q2) | C14 |
| 60 | Templates: full network allowlist and read paths, or a summary with 展开 | full / summary | Summary with 展开 (settings Q5) | C14 |
| 61 | Needs-you count in the title capsule in Slice 1 | show / slot empty | Show (C10 provides the count; C4 design) | C4, C10 |
| 62 | Initial prefix allowlist beyond Q12 (`git status`, `git diff`, `git log`, `ls`, `cat` in the worktree) | Q12 list only / more | Q12 list only; owner-editable per template (C9 design) | C9 |

**Already decided; not counted:**

- Q9 (verification runs automatically after lost contact, and the task stays unknown) was accepted with overview §12.1 (outcome-unknown Q4).
- The ADR 0001 §4 transport amendment (Q17) is applied in `docs/architecture/adr/0001-tech-stack.md` (amended 2026-12-10).
- Lead question, not for the owner: whether C11 lists C10 as a dependency (C11 design).

62 decisions
