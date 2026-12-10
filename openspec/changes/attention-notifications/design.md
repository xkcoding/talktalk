# Design: attention-notifications (C10)

Sources: `docs/architecture/overview.md` §2.2 (transaction, outbox, effect classes), §2.11, §5 (DP-07,
DP-18), §6 (escalation table), §8.3 (idempotency keys), §10.2, §12.1 Q7, §12.3 (G-7, G-8, G-10);
`design/system/states.md` §3 (feedback channels), §6.1–6.3; `design/system/status.json` (`notify`,
`notifyWhen`); Tauri documentation (Context7 `/tauri-apps/tauri-docs`, "Notifications" plugin page:
`isPermissionGranted`, `requestPermission`, `sendNotification`; Actions API "Mobile Only";
`/tauri-apps/tauri`: `WebviewWindow::set_badge_count`, `is_focused` permission).
Spec: `specs/attention/spec.md`.

## Context

- The registry already says which states notify (`notify: true`) and, for `task.blocked`, a
  free-text `notifyWhen` ("only the owner can unblock"). Overview §2.11 makes the core emit a
  `notification.candidate` for each such transition; the shell decides to post.
- Needs-you count is "one query feeds rail, dock and notifications" (`states.md` §6.3).
- Transitions happen inside `commit()` (C1): `decide(state, command) -> changes[], effects[]`, then
  CAS writes, audit rows and outbox rows in one transaction.
- Nothing exists yet: `apps/core/src/attention/**` and `apps/shell/src/notifications/**` are empty.

## Goals / Non-Goals

**Goals:** a needs-owner state cannot exist without an item; one item per request; answers reach only
current origins; one count; one notification per event; registry-driven so Slice 2 states notify
without new code.
**Non-Goals:** approval decisions (C13, C9), closed-shell posting (C15), card rendering (C14), IM.

## Decisions

### D1. Items are rows created by a transition observer inside `commit()`
- C10 registers an observer with C1: for every transition `(entity, id, from, to, reason)` it
  computes, in the same transaction, (a) items to open or close and (b) notification candidates.
- Alternative: origin owners (C11, C13, C12) each create items. Rejected: every origin would repeat
  the "same transaction, same dedupe, same registry rule" logic, and a forgotten call is exactly the
  silent failure this change exists to prevent. The observer makes the rule structural.
- Trade-off: C1 must expose the observer hook; without it this change cannot be applied.

### D2. Item kinds are answerable or navigational
- `approval` and `question` are answerable: `attention.answer` resolves them. `review`, `merge`,
  `unknown_outcome`, `blocked`, `credential`, `source` are navigational: they close when the origin
  leaves the state, and the owner acts through the domain command (`task.accept`, 标记结果, ...).
- Alternative: one generic answer command for all kinds. Rejected: acceptance, marking an unknown
  outcome and credential entry carry domain arguments and audit semantics the generic command
  cannot hold.

### D3. Route-back through an `OriginResolver` port per kind
- C10 owns the check order (item open, option valid, resolver says current) and the transaction;
  the resolver (C13 for approvals, C11 for questions) answers `isCurrent(origin, tx)` and returns the
  effect to enqueue with its preconditions. The send gate of C1 (INV-OUTBOX-004) is the second line
  of defence: even if the item check passes, a stale effect is superseded at send time.
- Alternative: C10 builds delivery effects itself. Rejected: it would have to know Codex request
  identity (`requestKey` = lane, connection epoch, request id; overview §2.5.1).

### D4. Notification candidates are a table, not an outbox effect
- A candidate row `(key, entity, id, state, since, status, claimedBy, lease)` is written in the
  transition's transaction and published on the change stream. A poster claims it by CAS, posts, and
  reports `posted`.
- Alternative: an outbox effect `notification.deliver` run by a core worker. Rejected: only a
  process attached to the owner's GUI session (the shell, or C15's helper) can post as the app; a
  core worker would need a second process anyway, and the outbox's `in_flight` semantics (unknown
  after a crash) are the wrong model for "repeat is harmless if the identifier is the same".
- The claim protocol is shared with C15, so the open and closed shell cannot both post.
- Idempotence on the macOS side relies on re-posting with the same identifier; whether the plugin
  exposes an identifier is verified in task 3.2 (manual); if it does not, the lease keeps duplicates
  to the crash window only.

### D5. `notifyWhen` becomes named predicates
- The registry's free-text `notifyWhen` maps to a code table: `owner_only_can_unblock`
  (`task.blocked` reasons `owner_input`, `merge_conflict`), `ci_green` (`task.awaiting_merge`, G-8).
  An unknown name notifies and audits a warning: a spare notification is cheaper than silence (P1).
- Alternative: hard-code per state. Rejected: Slice 2 adds `job.*` states; data-driven rules keep
  the completeness test (every `notify: true` state) meaningful.
- C0 should give `notifyWhen` a predicate id in `status.json` (a follow-up to C0's table); until it
  does, the table keys on `(entity, state)`.

### D6. Bodies carry no agent text
- Title = entity display name; body = registry label (+ reason copy) from code templates. Agent
  messages, commands and question text can contain secrets and appear on a locked screen.
- Alternative: include a redacted excerpt. Rejected for v1: the benefit is small (the owner opens the
  app to act) and redaction is a filter, not a proof (INV-CRED-001 relies on exact-match values the
  filter may not hold for text from another process).

### D7. Failed and late states notify but do not count
- The count answers "what is waiting on me": states of kind `needs_owner` and `unknown` produce
  items. `failed`, `done`, `late` produce candidates (they notify per the registry) but no item,
  matching overview §6 (attention kind "—"). Open question 1.

### D8. Shell poster
- Module `apps/shell/src/notifications/`: `poster` (claim, post, report), `focus` (window focus via
  the Tauri window API), `visibility` (screens register visible entity ids through a small store;
  nobody registered means "not visible"), `permission` (state and banner), `badge`
  (`set_badge_count`, no clearing on disconnect).
- Uses `@tauri-apps/plugin-notification` for `isPermissionGranted`, `requestPermission` and
  `sendNotification`. Click handling: desktop Actions are mobile-only, so activation shows the
  queue with the oldest open item selected.
- Alternative: native `UNUserNotificationCenter` from Rust for click actions. Not in v1: it widens
  the Rust surface (P6) for a click path C15's spike S5 may replace anyway.

## Interfaces consumed

| From | Needs |
|---|---|
| C0 | Registry data: entities, states, `notify`, `notifyWhen`, reasons; typed errors (`superseded`, `already_resolved`, `unknown_option`) |
| C1 | Transition observer in `commit()`; receipts; audit rows; outbox with preconditions; table migrations registered per module; change stream rows for `attention_items` and `notification_candidates` |
| C3 | `redact(text)` |
| C4 | `core.*` state; banner component; `StatusIndicator`; owner-channel bridge; stale stamp |
| C11 / C12 / C13 | `OriginResolver` per kind; delivery effects; item reopen on `delivery_failed` (C13) |
| C14 | Calls `registerVisibleItems(ids)` from screens that show items |

Provided: `raiseItem`, `closeItem`, `attention.answer`, `needsYouCount()` query and topic,
`notification.claim` / `notification.report` commands, candidate rows and the claim protocol for C15,
`ClosedShellNotifier` port (implemented by C15).

## Risks / Trade-offs

- [Do Not Disturb or Focus hides banners] → undetectable; the count and badge are the fallback.
- [Observer cost inside every commit] → it runs only on transitions into or out of registry states
  with items or `notify: true`; benchmarked in task 2.4.
- [Plugin cannot carry click actions] → documented limit, queue-on-activate fallback.
- [Dock badge without a window] → badge needs the app running; closed-shell badge is out of scope.
- [Reopening an answered item on delivery failure bends "one item per request"] → the id and dedupe
  key are unchanged, so the invariant (one owner-facing item per request) holds; the reason is audited.

## Open Questions

1. Should a `failed` task count toward the needs-you badge? Proposed: no (the owner can only retry or
   discard, nothing is waiting for a decision); it still notifies. Owner to confirm.
2. Ownership of `status.json` `notifyWhen` predicate ids: proposed as a C0 follow-up so the registry,
   not this change, names them.
