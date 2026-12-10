# Proposal: attention-notifications (C10)

**Stage:** 05 (acceptance criteria). Slice 1, batch 1.2. Depends on C1 `core-store-outbox`, C3 `credentials-keychain` (`redact(text)` for notification and item text; batch 1.1, so the batch order is unchanged) and C4 `shell-foundation`.

## Why

The owner is interrupted only when a decision or a result needs them, and then exactly once, in
context, with the answer going back to the right place (vision P1, U2). Today nothing does that: the
coordinating Claude Code session relays decisions by hand and the owner finds out by asking.
This change is the single place where "something needs the owner" becomes an item, a count and at
most one notification, so that rail, dock badge and macOS notifications can never disagree and a
needs-owner state can never exist without someone being told.

Serves `docs/product/vision.md`: P1 (minimal human attention), P3 (explicit scope: the owner is the
only resolver of uncertainty), P5 (an undelivered answer is visible, not retried silently), P9
(complexity belongs to the system); use cases U2 (each question reaches the user once, in context;
the answer flows back to the right lane), U1 (review and merge items) and, through the same
mechanism, U5 (scheduled-flow failures are never silent, delivered in Slice 2).

## Current workflow and baseline

Decisions and authorizations are relayed through the coordinating session: 42 decision relays (27
answered lane questions, 15 coordinator notes), 11 single-use grants, 25 repeat asks of an action
class across lanes and 7 within one lane (`B:relays`, `B:authorizations`, `B:repeatedQuestions`). A
question took a median of 2 coordinator events to be noticed (p90 6, max 9, `B:eventsToNotice`).
The owner polls by hand 55 times and the coordinator schedules 637 status wakeups
(`B:statusPolls`). Whether a question carried its lane context and whether an answer reached the
right lane are not logged (`docs/product/current-state.md` §3, "TM"). The weekly digest failed
silently 3 times: finished but not shown, a cycle that never ran, a stop on phone verification
(`B:digest.silentFailuresIncludingMissedCycles`). Notifications today: 15 herdr `notification.show`
calls in 60 days (`B:lanes.herdr.notificationShowOk`).

## What changes

- **Attention queue** in the core (`apps/core/src/attention/**`): items with kind, origin, context,
  code-enumerated options and a dedupe key; created and closed in the same transaction as the state
  that needs the owner.
- **Dedupe and route-back**: one open item per key; an answer is delivered only to a still-current
  origin, otherwise the item is superseded and nothing is sent.
- **One needs-you count** from one query, shown on the rail and the dock badge.
- **Notification candidates**: for every transition into a state whose registry entry has
  `notify: true` (and whose condition holds), exactly one candidate, driven by the registry data so
  new states notify without new code. Bodies are built from code-owned templates, never from agent
  text.
- **Core-side posting decision**: a notification worker in the core claims each candidate, applies
  the `design/system/states.md` §3 suppression rule from the shell's `presence` reports (window focused
  and the item visible), and hands the rest to a `NotificationPoster` port. Per spike S5 every
  notification goes through the notifier helper app, also while the shell is open, so there is one
  permission row (`spikes/s5-closed-shell-notify/REPORT.md`, recommendation 2); C15 provides the real
  poster, this change ships an in-memory fake.
- **Shell part** (`apps/shell/src/notifications/**`): reports `presence` (focus and visible items),
  shows the in-app banner when `notificationPermission` is denied or not determined, keeps the dock
  badge, and hosts the onboarding step that asks for notification permission while the owner is
  present (it calls C15's `notifier_request` through an injected port).
- **Question entity (G-18, approved by the owner 2026-12-10 in protocol)**: question items carry the display
  state `question.*` (pending, sending, answered, superseded, delivery_failed), handled like approval
  items.

## Capabilities

### New Capabilities
- `attention`: attention items, dedupe, route-back, the needs-you count, notification candidates
  and their lifecycle, core-side suppression from shell presence, the permission banner and
  onboarding step, and the `NotificationPoster` port.

### Modified Capabilities
- None.

## Scope and explicit non-goals

In scope: items, count, candidates, the notification worker and suppression, the `NotificationPoster`
port (fake), shell presence reporting, permission banner, onboarding step, dock badge.

Owned paths: `apps/core/src/attention/**` except `apps/core/src/attention/closed-shell/**` (owned by
C15; declared exception), and `apps/shell/src/notifications/**`.

Non-goals:
- The poster itself (notifier helper app, exec, permission state from its exit codes):
  C15 `notify-when-shell-closed` (spike S5, option (d)). Until C15 lands the port is a fake and
  candidates wait (risk R-A3).
- The approval state machine, the decision pipeline and grants (C13, C9). C10 supplies the item and
  the route-back; C13 supplies what "current" means for an approval and what is sent.
- Rendering of cards, lists and the approval card (C14 and the approved designs).
- Answering on the owner's behalf. No Bot or model answers an item in v1 (overview Q7, OD6).
- Notifications for U5 states are specified here as registry-driven behaviour but exercised by C18
  in Slice 2.
- Per-item deep links from a notification click: a click relaunches the helper, which opens the app
  (C15); per-item routing is not in v1.

## Guardrails and human review points

- The owner is the only resolver. An item resolves by an owner command or by its origin leaving the
  state; no timer answers it, and `autoResolutionMs` hints from agents are ignored.
- Authorization scope: this capability makes no approval decision. Its only automatic decisions are
  (a) item dedupe, (b) "origin no longer current, supersede", and (c) "post, suppress or expire a
  notification". Each leaves an audit row naming the rule. Uncertainty in (b) resolves to
  superseded without sending, which the owner sees as 已失效; uncertainty in (c) resolves to
  posting (a spare notification is cheaper than a missed one), bounded by the one-per-event rule.
- Human review point: the owner confirms the notification wording catalogue at acceptance (manual
  task) because notification copy is user-facing text under D-016.

## Success criteria

See `specs/attention/spec.md` ("Acceptance metrics"): 0 questions or approvals reaching the owner
twice, 0 answers delivered to a stale origin, 0 notifications for a state with `notify: false`, every
registry state with `notify: true` notifying exactly once per entry, count equal on all surfaces,
and no agent-authored text in any notification.

## Security considerations

- Notification bodies are built from templates plus ids, the entity name and registry labels; agent
  messages, command lines and question text never appear in them (they can hold secrets and are
  shown on a lock screen). Redaction runs anyway (INV-NOTIFY-002).
- Item text that is stored (question text, normalized action) passes the credential redaction filter
  first (INV-CRED-001).
- The poster (C15's helper) receives only the composed title, body and identifier and holds no owner
  token (INV-CLOSED-001); `presence` frames carry entity ids only, no text.

## Risks and dependencies

- R-A3: posting depends on C15 (notifier helper); until then candidates wait.
- macOS Focus modes and Do Not Disturb silently suppress banners and cannot be detected; the
  needs-you count is the fallback and the reason it is the single source.
- Needs hooks from other changes: a transition observer inside `commit()` (C1), banner and `core.*`
  state (C4), an `OriginResolver` implementation per item kind (C11, C12, C13), a table
  migration registered through C1, the `presence` frame and `settings.notificationPermission` field
  (C0), delivery of `presence` per connection (C5), and the real poster plus `notifier_request` (C15).
