# Proposal: shell-lanes-approvals (C14)

Stage: 05 (acceptance criteria). Slice 1, batch 1.2. Capability: `work-surfaces`.

## Why

U1 and U2 only work if the owner can see every lane, answer every question once, accept or send back a result with the evidence in front of them, and know what happens after acceptance, all without asking anyone for status. Today the owner supervises through a coordinator chat: 637 scheduled status wakeups plus 55 hand-typed progress asks, 42 decisions relayed by hand, 38 merge-approval messages and 19 cleanup asks over 100 lanes (`scripts/baseline/out/baseline.json`: `statusPolls.*`, `relays.decisionRelays`, `cleanup.*`). The screens in this change are the owner's whole review surface once agents write the code (vision P8, P9, D-012).

## Vision sections served

U1, U2, P1 (speak only when a human action is needed), P2 (evidence over claims: the owner sees the evidence bundle, not an agent's say-so), P3 (the card shows the exact scope being granted), P5 (unknown outcomes are shown honestly and never retried automatically), P9, D-002, D-016, D-012 (design before build).

## Current workflow and baseline

See `docs/product/current-state.md` §2 and §3. Relevant baseline fields: `statusPolls.ownerFreeTextProgressAsks = 55`, `statusPolls.scheduledStatusCommands = 637`, `relays.decisionRelays = 42` (27 answered lane questions + 15 coordinator notes), `authorizations.grants = 11` (all single-use), `repeatedQuestions.repeatAsksAcrossLanes = 25` and `repeatAsksWithinSameLane = 7`, `cleanup.ownerMergeApprovalsInDispatchSessions = 38`, `cleanup.ownerCleanupAsks = 19`, `rework.allAgents.returnedAtLeastOnce = 52 of 100`, `eventsToNotice.median = 2` coordinator events between "lane blocked" and the answer reaching it.

## What Changes

- Lanes board and lane detail: live rows for every task from the core projection, elapsed time, reason, steps, no refresh control; a needs-you section; dispatch sheet.
- Approval card (approved design) with its queue, receipts, keyboard set and the question card for agent questions.
- Review and acceptance screen: checklist, evidence bundle, diff, accept bound to the displayed candidate, send back, discard.
- Merge-waiting and finalizing views: PR link, CI state, send back from a CI failure; no merge control.
- Unknown-outcome item: 查看记录 · 标记结果 · 重新派发, never automatic.
- Settings: agents (instances, readiness, coverage gaps, untested opt-in, PATH and proxy), repo templates (mandate template per repo and kind, default checks, credential injection list), credentials (references and states, value entry, removal).
- Open-from-notification routing for every attention kind.

## Capabilities

### New Capabilities
- `work-surfaces`: the owner-facing surfaces for dispatching, supervising, answering, accepting and configuring engineering work.

### Modified Capabilities
None.

## Design status (G1)

| Surface | Design artifact | Status |
|---|---|---|
| Approval card (all states, queue, tiers, keyboard) | `design/screens/approval-card/spec.md`, HeroUI prototype `design/prototypes/heroui` (`ApprovalCard`), owner chose `blend` 2026-12-09; status vocabulary `design/system/states.md` §6.2 | Approved (owner chose `blend` 2026-12-09; last changed in 852c88b) |
| Lanes board, lane detail timeline, needs-you section, dispatch sheet | D1: `design/screens/{lanes-board,lane-detail,needs-you}/spec.md` | drawn (4c486dc); owner approval at step 05 sign-off |
| Review and acceptance (checklist, evidence, diff), merge-waiting, unknown-outcome item | D1: `design/screens/{review,outcome-unknown}/spec.md` | drawn (4c486dc); owner approval at step 05 sign-off |
| Question card | D1: `design/screens/needs-you/spec.md` (question card), prototype `QuestionCard` | drawn (4c486dc); owner approval at step 05 sign-off |
| Settings: agents, repo templates, credentials | D1: `design/screens/settings/spec.md` | drawn (4c486dc); owner approval at step 05 sign-off |

Each screen requirement in the spec cites D1. Per ADR 0002 G1 no `apply` of those requirements starts before the owner approves the D1 screens under `design/screens/` (at step 05 sign-off). The approval card requirement can be applied once C0 and C4 are merged; its host surface (lane detail) is D1.

## Scope and non-goals

In scope: `apps/shell/src/{lanes,review,approval,settings}/**` and their tests.

Non-goals: any core behaviour (C9, C10, C11, C12, C13); notification posting (C10, C15); the conversation screen and its inline approval cards (C19); schedules; a merge button (the owner merges on GitHub, OD4); an embedded terminal (takeover opens the owner's terminal, RA1); free-form task dispatch UI unless C11 supports `kind = free` (open question Q5); Claude Code, agy and omp instances (Slice 3); a decision model or auto-answer of any kind (OD6).

## Guardrails and human review points

- The owner decides: every approval, every question, acceptance, send back, discard, unknown-outcome resolution, template edits, credential entry and removal, opt-in to an untested agent version.
- The shell never decides: it sends the owner's choice with the ids it displayed; the core re-checks the origin and may answer `superseded`.
- Human checkpoints in this change: owner approves D1 before apply; owner confirms the keyboard set (approval-card spec, open question 4); owner confirms the labels proposed by the registry gaps (收尾中).

## Success criteria

- Every attention kind (approval, question, review, merge, unknown_outcome, blocked on owner input, credential) has an in-app answer path (7 of 7 in the component tests).
- No control whose purpose is to refresh or poll exists on any surface.
- Each approval card and question shows agent, lane, change id and the exact action or question.
- State coverage per surface: 100% of `screen-checklist.md` rows drawn or `n/a` with a reason; baselines in light, dark, reduced motion.
- Golden journeys (C16) pass against these screens.

## Security considerations

Credential values are entered in a masked field, sent once, cleared immediately and never rendered or logged (INV-CRED-001 consumer side). Evidence tails arrive already redacted from the core and are never un-redacted in the UI. The approval card shows the exact normalized action so the owner cannot be misled by a summary. Tier 3 requests never show "Allow for task". The shell holds no opener or filesystem permission: opening the owner's terminal or a PR page is a core effect requested by command.

## Risks and dependencies

- Depends on C0 (entities, commands, registry gaps G-1, G-5, G-8, G-9, G-10, G-11, G-15, and G-18 `question` approved by the owner 2026-12-10), C4 (frame, status components, bridge), D1 (owner-approved designs). Runtime peers whose interfaces this change assumes are listed in design.md "Interfaces consumed": C9 (mandate template and coverage gaps), C10 (attention items, count), C11 (task commands), C12 (evidence bundle, accept), C13 (approval projection), C3 (credential states), C8 (agent readiness).
- R1: the D1 screens (including lane detail, needs-you and the question card) are drawn but not yet approved; layout may still change at sign-off.
- R2: the credential value must travel to the core once over the owner socket, which seems to conflict with "wire messages carry refs only" (INV-CRED-001). Q2.
- R3: if D1 changes shape, the requirements that cite it change with it; only behaviour and states are locked here.

## Open questions for the owner

- Q1: (D1 now draws lane detail, needs-you and the question card.) Remaining: a first-use or empty line (poem) for the settings modules, or confirm that settings lists have no poem.
- Q2: Confirm `credential.set` as the single owner-authenticated exception that carries a secret value over the owner socket (redacted from receipts, audit and logs), owned by C3 and C0. If rejected, credential entry moves to Keychain Access and this change only lists states.
- Q3: Confirm the approval-card keyboard set (⌘↩, ⌥⌘↩, ⌘⌫, ↩ in note, Space, Esc, arrows).
- Q4: The core answers open-lane and open-PR requests by running `open` (no opener capability in the shell). Confirm.
- Q5: Is a `free` (non-OpenSpec) dispatch in Slice 1? Overview DP-04 says "or downgrade to free". Default here: no, a refused change shows its reason and the owner fixes it.
