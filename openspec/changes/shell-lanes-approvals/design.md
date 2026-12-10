# Design: shell-lanes-approvals (C14)

## Context

C14 is the owner's review surface for U1 and U2 (see `proposal.md`). It is pure presentation and command issuing: every decision, check and state transition lives in the core (C9 to C13). The shell may only render projections, send owner commands over the C4 bridge, and keep ephemeral input state (a note being typed, checkboxes before accept).

Sources: overview §2.7 (approvals), §2.8 (verification, acceptance, finalize), §2.11 (attention), §6 (escalation table, which this change renders row by row), §7.1 and §7.2 (flows), §12.1 (Q3, Q12, Q18, Q19, Q20 recommendations accepted by the owner 2026-12-10); `design/screens/approval-card/spec.md`; `design/system/states.md`, `status.json`; `docs/product/current-state.md` §2-§3 (baseline).

## Goals / Non-Goals

Goals: every escalation row of overview §6 that concerns the owner has one place and one set of actions; the approval card is the approved design, built on the C4 components; nothing on screen is invented by the shell.

Non-goals: any logic that classifies, scopes or decides; notification posting; conversation host for cards (C19 reuses the same card component later); a terminal.

## Interfaces consumed (assumptions on other lanes, to be confirmed by those changes)

| Capability | Provides (name as used here) | Notes |
|---|---|---|
| C0 `protocol` | Topics `tasks`, `attention`, `approvals`, `questions`, `agents`, `templates`, `credentials`, `settings`, `evidence:<taskId>`; commands `task.dispatch`, `task.cancel`, `task.retry`, `task.accept{taskId, candidateSha, confirmedItemIds[]}`, `task.sendBack{taskId, note}`, `task.discard`, `task.resolveUnknown{taskId, resolution: review \| done \| failed \| redispatch, note?}`, `attention.answer{attentionId, answer}`, `approval.resend`, `question.resend`, `template.save`, `agent.configure`, `agent.optIn`, `settings.update`, `credential.set`, `credential.remove`, `credential.check`, open commands `task.openLane`, `task.openPr`; the `presence` frame (sent by C10's shell part from what screens register); registry additions G-1 (`task.finalizing`), G-5 (`agent.*`), G-8 (`task.awaiting_merge`), G-9, G-10, G-11 reasons, G-15 (`awaiting_merge.ci_failed`), G-18 (`question` entity, approved by the owner 2026-12-10) | Exact names are C0's. The shell must not compile if a name it uses is missing (generated types). |
| C4 `shell-foundation` | Frame and module registry, channel bridge and `CommandClient`, `StatusIndicator`, `RiskChip`, `CountBadge`, `StatusCapsule`, `<Icon>`, banner host, stale presentation, copy and baseline tooling | C14 registers its destinations through the module registry |
| C9 `authz-mandates` | Template schema and validation errors (interpreter prefix, budget above 2), coverage gaps per instance, tier and reasons per approval | UI shows what the core returns |
| C10 `attention-notifications` | Attention items (`kind`, `origin`, `options`, `state`), needs-you count, dedupe, route-back (all via C0 rows; C10 is a same-batch peer, not a dependency); C4's `registerVisibleItems` registry (C10 reads it to build `presence`, so the core suppresses notifications for items on screen), the notification-permission banner (rendered by C10 through C4's banner host) | Count never computed in the shell; C14 never posts notifications |
| C11 `u1-dispatch-lanes` | Task rows with `{state, since, reason, asOf, version}`, fix-round counters, dispatch preflight result, cancel, retry, open-lane effect | |
| C12 `u1-verify-finalize` | Evidence bundle (below), accept with candidate binding and typed errors `precondition_failed` (`stale_candidate`, `checklist_incomplete`), finalize steps, PR and CI state, open-PR effect | |
| C13 `u2-decision-relay` | Approval projection (`pending`, `sending` (+`after` timing), outcomes, `delivery_failed`, `superseded`, `expired`), exact normalized action, grant text | |
| C3 `credentials-keychain` | Credential refs and states, `credential.set` | Q2 |
| C8 `adapter-codex` | Instance readiness, version, pinned set, capability flags | |

Evidence bundle shape consumed (behaviour, C12 owns the schema): candidate `{candidateSha, headSha, dirtyDigest, targetSha}`; checklist items `{itemId, source, kind: command | manual | needs_owner_review, result, command?, exitCode?, durationMs?, tail?}`; `defaultChecks[]` with detection source; `tamperFlags[]` with reason and requires-confirmation; `ignoredFilesReused`; `denied{paths, hosts}` counts; `fixRounds{used, max}`; `diff` reference for lazy loading.

## Decisions

### D1. The shell is a projection renderer; no local outcomes

All outcomes come from projections. Between an owner action and the projection update, the only visible state is the busy control (label kept, spinner). This is what makes "Done means verified" survive the UI (V P2; INV-SURFACE-001). The alternative, optimistic receipts for snappier feel, was rejected: the approval ack (`serverRequest/resolved`) and the decline path can fail, and a receipt that later flips is exactly the confusion the registry exists to prevent.
- Source: overview §2.5.1 (acknowledgement), §7.2 variants; `states.md` §6.3.

### D2. Approval card is a port of the approved component, driven by the registry

The card is the HeroUI composition in `design/prototypes/heroui/src/App.tsx` (`ApprovalCard`), ported to `apps/shell/src/approval/`, with state words and glyphs taken from `approval.*` and risk chips from `RiskChip`. Prototype states `pending`, `pending-expanded`, `approving`, `approved`, `approved-task`, `denied`, `expired`, `queued`, `failed` map to registry states `pending`, `sending`, `allowed_once`, `allowed_for_task`, `denied`, `expired`, `superseded`, `delivery_failed` (spec supersession notes in `approval-card/spec.md` and `states.md` §6.2). The prototype's local `setApprovalState` is replaced by the projection; its window-wide shortcuts become a keyboard hook active only while the card is the active, focused-or-nothing-focused element.
- Deny also goes through `sending` (resolves open question 1 of the card spec: registry transitions make every answer wait for the acknowledgement).
- Expired cards are not re-askable in v1 (card spec open question 3; the agent stopped waiting).
- "Allow for task" shows the exact grant in the details (argv, cwd, digest for interpreters) before sending (card spec open question 2; overview §2.7).
- Source: `design/screens/approval-card/spec.md`, `states.md` §6.2, overview §2.7.

### D3. Approval answers carry ids, never scope

`attention.answer{attentionId, decision: allow_once | allow_for_task | deny, note?}`. The shell does not send the tier, action or requestKey; the core resolves them from the attention item and re-checks currency (INV-APPROVAL-002). On tier 3 the control is absent and the command schema (C0) has no task-scope value for that attention item; the core also rejects it (INV-AUTHZ-001).

### D4. Accept binds the displayed candidate

`task.accept` carries `candidateSha` and the ids of confirmed items. The shell keeps confirmations in memory keyed by `candidateSha` and drops them when the projection's candidate changes. The core validates both and answers typed errors; the shell renders the new state. Alternative: confirmations stored in the core as separate commands (`review.mark`). Rejected: one command is atomic with the decision and the core already has the audit row; per-item commands multiply races with re-verification.
- Source: overview §2.6.4 (candidate), §2.8.2 steps 5-6, §2.8.4 (re-check before final actions), INV-DISPATCH-005, INV-VERIFY-001.

### D5. No merge, no opener permission

The owner merges on GitHub (OD4). The PR page and the owner's terminal are opened by the core running `open`, requested by the open commands, so the WebView needs no opener, shell or filesystem capability (C4 capability audit). The core validates the URL is the PR it created. Alternative: Tauri opener plugin with a URL scope. Rejected: a static scope cannot follow the repo's forge host, and a permission in the WebView is the larger surface. Open question Q4 asks the owner to confirm.

### D6. Question card states come from the `question` entity (G-18)

The D1 question card (`design/screens/needs-you/spec.md`) draws `question.pending`, `sending`, `answered`, `superseded` and `delivery_failed`. These are the proposed protocol entity `question` (G-18, approved by the owner 2026-12-10 at sign-off), rendered through `StatusIndicator` like approval states, with the words shared with approvals read from the registry. `delivery_failed` offers 重新发送, which sends `question.resend` on owner action only (P5). Alternative (earlier reading of G-7): map a question to `task.blocked(owner_input)` and show no indicator. Rejected by D1: the card needs sending, answered and failed words. If the owner rejects G-18, the card falls back to that mapping with no layout change.

### D7. Settings forms validate in the core

Forms render fields from the template schema (C9/C0), send `template.save`, and display the core's typed validation errors. The shell enforces only convenience limits (fix rounds field capped at 2). The prefix-allowlist check, interpreter rejection and budget limits are the core's decisions (INV-AUTHZ-002, INV-DISPATCH-006). The credential value path (Q2): a masked, uncontrolled input; read once on submit; the field is reset synchronously before the command resolves; the command object is not stored in the `CommandClient` pending map beyond the send (it is resent only if its `result` was lost, within the same shell process, and dropped on success or app quit). Alternative: write the Keychain from the Rust host. Rejected: `secrets/` is the only Keychain caller (overview §2.12, §9).

### D8. Routing from attention items

A pure function `routeFor(attentionItem) -> route` maps kind and origin to a surface; it is used by the needs-you section, and by notification activation if C15's click relaunch can carry a target (C15 task 1.2; owner question). Superseded items route to a view that shows their superseded state. Every screen that shows attention items registers them with C4's `registerVisibleItems` so the shell's `presence` frames are accurate (read by C10, `design/system/states.md` §3 suppression).

### D9. Lists and long content

Lanes board and queue are plain lists (tens of rows). The diff and evidence tails are the only long content: virtualized with dynamic measurement (ADR 0001 M4), parsed incrementally (M3). Animated reflow uses FLIP and clip, never `height` (M2); the card collapse into a receipt follows the card spec.

### D10. Evidence the owner sees for design review

For each surface the PR attaches the G1 checklist rows, the baselines in light, dark and reduced motion, and a diff gallery against the design baseline (C4's tolerance constant). For D1 surfaces these are produced after D1 approval.

## Risks / Trade-offs

- [D1 not yet approved] -> D1 screens are drawn (commit 4c486dc); tasks for D1 surfaces start only after the owner approves them at step 05 sign-off (ADR 0002 G1).
- [Registry gaps not yet merged] -> tasks reference generated types; compilation fails until C0 lands, which is the intended signal.
- [Two possible hosts for the card (lane detail now, conversation later)] -> the card component takes only projection props and a command callback, so C19 reuses it unchanged.
- [Owner confirmations lost on re-verification] -> intended; shown with an explanation, not silently.
- [Keyboard set unconfirmed] -> single table in code; changing keys edits one file and one baseline.

## Open Questions (deferrable)

- Column set and density of the lanes board are a D1 decision.
- Whether the lane detail also shows the raw journal tail is out of scope (V P4: terminal output is not delivery).
