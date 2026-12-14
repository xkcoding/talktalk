# Proposal: shell-dispatch-and-activation (follow-up to C14 `shell-lanes-approvals`)

Stage: 06 (build). Owner answers to Q1–Q4 recorded 2026-12-14 (see "Owner decisions"). Owner change: C14 `shell-lanes-approvals` (capability `work-surfaces`). Consumer: C16 `slice1-closed-loop-e2e` (tasks 3.1–3.3, 4.1–4.4, 5.1, 5.2, 8.1). Owner decision 2026-12-14: C16 does not edit other changes' paths; each missing interface is delivered by a small follow-up in the owning module.

## Why

C14's surfaces are built and tested against demo compositions, but the production shell (`LiveTauriShell`, `apps/shell/src/App.tsx:127-228`) does not wire three of them, so the assembled Slice 1 loop cannot be driven through the real app:

1. **No dispatch entry.** `App.tsx:131` calls `registerWorkSurfaces(created, client)` without a change list; `lanes/register.tsx:21` defaults it to `[]`; `lanes/LanesModule.tsx:128` offers 派发 only when `changes.length > 0`. Only the dev demo passes a hard-coded list (`lanes/WorkSurfacesFlowDemo.tsx:9-10`: "the live shell has no change source yet (no protocol topic lists them)"). The owner cannot dispatch from the app (vision U1).
2. **No presence.** The live shell creates no notification controller and no visible-subjects registry. `createNotifications` is only built for the onboarding check build with a throw-away client and registry (`App.tsx:103-125`). `NeedsYou`, `LanesBoard`, `LaneDetail` and `ReviewScreen` accept an optional `visibleSubjects` registry (`NeedsYou.tsx:30`, `LanesBoard.tsx:37`, `LaneDetail.tsx:36`, `review/ReviewScreen.tsx:34`) but `LanesModule.tsx:135-167` and `TaskScreen.tsx:49-55` never pass one. The core therefore never receives a `presence` frame and cannot suppress a notification for an item already on screen (vision P1; C10 "Suppression decided in the core from shell presence").
3. **No notification activation.** Nothing in the shell recognises a notification activation, navigates to 等你处理, or selects an item. `NeedsYou` has no active item (D1 `design/screens/needs-you/spec.md` anatomy 3: ink bar plus `aria-current`), `AppFrame` keeps its selection private (`app/AppFrame.tsx:32`), and the empty poem shows only when the topic holds no rows at all (`NeedsYou.tsx:289`), while the core keeps answered and superseded items as rows (`apps/core/src/attention/item.ts:13,126,141`). So "all resolved shows the empty state" (C15 "Click behavior", scenario "Item already handled") can never hold.

Impact if not fixed: C16 journeys stop in their prerequisite check with "C14 shell-lanes-approvals" gaps, and Slice 1 cannot be signed (`docs/process/stages.md`).

**Already required by C14.** Rows 1 and 2 are implementation gaps against existing C14 requirements: "Dispatch sheet" (the owner chooses repo, change, agent instance and template) and "Needs-you section", scenario "Visible items reported". Row 3 is partly new: C14's scenario "Open from a notification" routes per item, while C15's "Click behavior" (moved from C10 at review #10, `openspec/changes/attention-notifications/design.md` "Notification activation ownership") asks for the queue with the oldest open item selected. This change modifies C14's requirements to match C15 and adds the live-shell composition requirement.

## Vision sections served

U1 (dispatch from the app), U2 (each question reaches the owner once: presence lets the core avoid a second channel for an item already on screen), P1 (speak only when needed: suppression and a click that lands on the work), P2 (the click changes nothing; only owner actions send commands), P9 (the app opens where the owner is needed).

## Current workflow and evidence

C14 verified these surfaces through `?demo=` compositions and `apps/shell/test/lanes/work-surfaces-flow.spec.ts` (the demo passes `FLOW_CHANGES`). C10 verified the controller with a fake bridge (`apps/shell/src/notifications/controller.test.ts`); its README assigns composition to the assembled shell (`apps/shell/src/notifications/README.md:1-5`). C15 left the routing signal open: the helper opens the app by absolute path with no marker, "so the shell cannot distinguish it from an ordinary open … A separate routing signal, if wanted, is the owner's P3 #45 decision" (`openspec/changes/notify-when-shell-closed/design.md` D6). C15 task 1.2 was deferred by the owner 2026-12-14 (`notify-when-shell-closed/verify.md`).

## What Changes

- Live shell dispatch entry: the work surfaces read the dispatchable OpenSpec changes per repo from the `repos` projection that `core-repo-onboarding` adds. The dispatch sheet lists only the selected repo's changes, and 派发 on the 任务 board (confirmed by the owner) appears when at least one is listed.
- Live shell presence: `LiveTauriShell` creates one visible-subjects registry and one notification controller on its owner-channel client and the Tauri window bridge. It threads the registry to every C14 screen that shows attention items or their origins and disposes both with the shell.
- Notification activation: the shell listens for one recognised activation signal (a Tauri event, contract in design D4). On that signal it shows 等你处理, resets that destination to its list, and selects the oldest open item with the D1 active-item treatment. It sends no command. When no item is open it shows the D1 `empty` state.
- Needs-you empty state follows "no item is open" instead of "no rows": only the poem shows, and answered and superseded receipts are not listed (owner decision Q3).
- No C4-owned file is edited. The optional `AppFrame` navigation prop and the `core:window:allow-set-badge-label` capability come from the C4 follow-up `shell-frame-navigation-badge`; this change only uses them.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `work-surfaces` (delta against C14's `openspec/changes/shell-lanes-approvals/specs/work-surfaces/spec.md`; C14 must be archived first): MODIFIED "Dispatch sheet" and "Needs-you section"; ADDED "Live shell composition" and "Notification activation".

## Scope and non-goals

In scope: `apps/shell/src/App.tsx` (`LiveTauriShell` only), `apps/shell/src/lanes/**`, `apps/shell/src/review/ReviewScreen.tsx` and `work-surface-states.ts` (registry pass-through and the new baseline state), and tests under `apps/shell/test/**`.

Non-goals: the activation emitter (`notify-activation-signal`); any protocol field, topic or command, and any core producer of repo rows or change lists (`core-repo-onboarding`); any C4-owned file, including `AppFrame.tsx`, `src-tauri/capabilities/` and the capability audit test (`shell-frame-navigation-badge`); the notification permission banner and onboarding placement (C10 components, mounted by a later onboarding change); per-item notification deep links; ↑ ↓ queue navigation beyond what D1 already specifies for the active item; owner-approved external checks (not in Slice 1, owner 2026-12-14); any C16 path.

## Guardrails and human review points

- Activation is navigation only. It sends no `attention.answer`, `question.resend`, `approval.resend` or any other command. Every decision stays an owner action (C14 "Guardrails").
- Dispatch stays one owner command. The core's preflight (`apps/core/src/dispatch/gate.ts`, `openspec validate <id> --strict`) remains the authority; a listed change can still be refused with the typed reason.
- Owner review points: the baseline gallery of the needs-you active item against D1 (G1, G3).

## Success criteria

- The production shell over the IPC shim shows 派发 and sends exactly one `task.dispatch{kind: change}` for a listed change; without listed changes it shows no 派发 (C16 3.1–3.3, 4.1–4.3, 5.1, 5.2 unblocked on the shell side).
- Over the shim, the production shell sends `presence` with `focused: true` and the subjects of the items on screen while the window is focused, and `focused: false` after blur and while hidden (C16 4.4).
- On the recognised signal the production shell shows 等你处理 with the oldest open item `aria-current` and focused, sends 0 commands, and shows the poem when no item is open (C16 8.1). An ordinary launch without the signal behaves as today.
- `bun run --cwd=design verify`, baselines in light, dark and reduced motion, and contrast pass for the new active-item state.

## Security considerations

This change adds no IPC command and no capability; it uses `set-badge-label` (a number on the Dock tile) once `shell-frame-navigation-badge` grants it, and no opener, filesystem or shell permission. The activation listener accepts only one event name from the app's own Rust host and treats its payload as absent, so the payload cannot carry an id, URL or command. Presence carries entity ids only (C0 schema, at most 64 subjects, `notifications/controller.ts:70-71`). Dispatch sends only ids the projection supplied (INV-SURFACE-001).

## Risks and dependencies

- Depends on C14 being archived (the delta modifies its requirements); on C10 (controller and bridge); on `core-repo-onboarding` (repo rows with their dispatchable change list, and the core repo handlers); on `shell-frame-navigation-badge` (`AppFrame` navigation prop, badge capability); and on `notify-activation-signal` (the native emitter of `notification-activated`). All three are sibling follow-ups drafted 2026-12-14.
- Until `core-repo-onboarding` merges, the production dispatch sheet has no repo or change to offer: today `RepoRow` has no change list (`packages/protocol/src/owner/rows.ts:284-292`), the core has no handler for `repo.add` or `repo.confirmChecks` and serves an empty projection (`apps/core/src/daemon/serve.ts:107`). Task 1.3 waits for it.
- Until `notify-activation-signal` merges, the activation behaviour is reachable only through the shim; a real banner click lands on 等你处理 (order 10, `register.tsx:22-27`) with nothing active.
- Until `shell-frame-navigation-badge` merges, tasks 2.4 and 3.3 cannot start.

## Owner decisions (2026-12-14)

- Q1: dispatchable changes per repo come from the protocol field and core repo handlers of `core-repo-onboarding`; this change depends on it. The 派发 button on the 任务 board is confirmed as drawn in the lanes-board design.
- Q2: approved. The shell listens for the payload-less Tauri event `notification-activated`; the native emitter is the C15 follow-up `notify-activation-signal`.
- Q3: approved. An empty 等你处理 shows only the poem; answered and superseded receipts are not listed.
- Q4: this change edits no C4 file. The C4 follow-up `shell-frame-navigation-badge` adds the optional `AppFrame` navigation prop and the `set-badge-label` capability.
