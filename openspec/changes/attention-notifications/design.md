# Design: attention-notifications (C10)

Sources: `docs/architecture/overview.md` §2.2 (transaction, outbox, effect classes), §2.11, §5 (DP-07,
DP-18), §6 (escalation table), §8.3 (idempotency keys), §10.2, §12.1 Q7, §12.3 (G-7, G-8, G-10);
`design/system/states.md` §3 (feedback channels), §6.1–6.3; `design/system/status.json` (`notify`,
`notifyWhen`); `spikes/s5-closed-shell-notify/REPORT.md` (option (d) notifier helper as the only poster,
suppression moved to the core, denied state silent in `add()`, first prompt blocks, same identifier
replaces); Tauri documentation (Context7 `/tauri-apps/tauri`: `WebviewWindow::set_badge_count`,
`is_focused` permission); protocol (C0): `presence` frame, `settings.notificationPermission`, G-18
`question` entity.
Spec: `specs/attention/spec.md`.

## Context

- The registry already says which states notify (`notify: true`) and, for `task.blocked`, a
  free-text `notifyWhen` ("only the owner can unblock"). Overview §2.11 makes the core emit a
  `notification.candidate` for each such transition. S5 moved the posting decision into the core:
  the notifier helper posts every notification, and the core suppresses using the focus and
  visibility the shell reports.
- Needs-you count is "one query feeds rail, dock and notifications" (`states.md` §6.3).
- Transitions happen inside `commit()` (C1): `decide(state, command) -> changes[], effects[]`, then
  CAS writes, audit rows and outbox rows in one transaction.
- Nothing exists yet: `apps/core/src/attention/**` and `apps/shell/src/notifications/**` are empty.
  `apps/core/src/attention/closed-shell/**` belongs to C15 (declared exception).

## Goals / Non-Goals

**Goals:** a needs-owner state cannot exist without an item; one item per request; answers reach only
current origins; one count; one notification per event; registry-driven so Slice 2 states notify
without new code.
**Non-Goals:** approval decisions (C13, C9), the poster and permission probing (C15), card rendering
(C14), IM.

## Decisions

### D1. Items are rows created by a transition observer inside `commit()`
- C10 registers an observer with C1: for every transition `(entity, id, from, to, reason)` it
  computes, in the same transaction, (a) items to open or close and (b) notification candidates.
- Alternative: origin owners (C11, C13, C12) each create items. Rejected: every origin would repeat
  the "same transaction, same dedupe, same registry rule" logic, and a forgotten call is exactly the
  silent failure this change exists to prevent. The observer makes the rule structural.
- Trade-off: C1 must expose the observer hook; without it this change cannot be applied.
- Merged C1 observers read the final state rows of a round before their returned writes are applied
  (`apps/core/src/store/apply.ts`). For a shared request, C10 nominates one subject by entity/id,
  preferring the explicit approval over its task mirror. If an old question closes while a successor
  for the same key is present, the old subject's callback closes and re-raises together. This keeps
  the unique-key constraint and re-ask link independent of callback order. Candidates for item-backed
  events use that same leader and item identity, so task mirrors cannot produce extra posts.
  An approval closing through its domain owner or expiry never reopens its waiting task mirror: it
  represents the same settled request. Only a genuinely new approval request creates a new item.
  Across commits, `raiseItem` adopts the explicit approval's subject, origin, options and display
  state by request key, preserving the original item id and request candidate key. Unposted
  candidates also adopt the approval's state episode; already posted/suppressed decisions remain final.
- Field-only observations use merged `store-observer-field-updates` (PR #18): callbacks expose
  `fieldsChanged: readonly string[]` and fire even when state/reason are unchanged. C10 handles
  changed `pr` fields; real-store first-green and repeated-green tests run in normal gates.
  The owner clarified on 2026-12-11 that keys are sorted, top-level, and include additions/removals;
  pure state/reason changes and deletes use `[]`, while no-op writes produce no callback. Previous
  values are unavailable; C10 persists every CI outcome, including pending/unknown, via `ctx.record`; a changed green/failed outcome uses
  its state-row version as an event discriminator. Identical observations retain the prior key. A newer outcome expires unposted older
  event candidates atomically, even if green returns later in the same episode.

### D2. Item kinds are answerable or navigational
- `approval` and `question` are answerable: `attention.answer` resolves them. `review`, `merge`,
  `unknown_outcome`, `blocked`, `credential`, `source` are navigational: they close when the origin
  leaves the state, and the owner acts through the domain command (`task.accept`, 标记结果, ...).
- Alternative: one generic answer command for all kinds. Rejected: acceptance, marking an unknown
  outcome and credential entry carry domain arguments and audit semantics the generic command
  cannot hold.

- Question items carry the display entity `question` (G-18, proposed in protocol, owner approval at
  step 05 sign-off): `pending → sending → answered | delivery_failed | superseded`, `delivery_failed →
  sending` (owner `question.resend`), `superseded` reasons `task_ended`, `cleared`. The item opens with
  `question.pending` and closes with `answered` or `superseded`; `delivery_failed` reopens it with the
  same id and key, exactly like an approval. Alternative (the earlier reading of G-7): map a question
  to `task.blocked(owner_input)` with no state of its own. Rejected: the D1 question card needs
  sending, answered and failed words, and a `tt ask` question can coexist with a running task.

### D3. Route-back through an `OriginResolver` port per kind
- C10 owns the check order (item open, option valid, resolver says current) and the transaction;
  the resolver (C13 for approvals, C11 for questions) answers `isCurrent(origin, tx)` and returns the
  effect to enqueue with its preconditions. The send gate of C1 (INV-OUTBOX-004) is the second line
  of defence: even if the item check passes, a stale effect is superseded at send time.
- Alternative: C10 builds delivery effects itself. Rejected: it would have to know Codex request
  identity (`requestKey` = lane, connection epoch, request id; overview §2.5.1).

### D4. Notification candidates are a table, claimed by the core's notification worker
- A candidate row `(key, entity, id, state, since, status, attempts, result?, lease)` is written in the
  transition's transaction. The core's notification worker claims it by CAS with a lease, decides
  `suppressed` or post (D8), calls `NotificationPoster.post({identifier: key, title, body})`, and
  records the result: `posted`, or a reason (`permission_denied`, `permission_not_determined`,
  `poster_unavailable`, `poster_timeout`, `failed`).
- The worker rechecks state, episode and the named predicate/outcome at claim and immediately before
  calling the poster. An obsolete green CI candidate cannot post while checks are pending or failed.
- Episode identity uses a module-owned durable per-origin sequence, advanced atomically on state
  entry/exit. C1 does not expose audit sequence inside observers; this monotonic record version
  avoids relying on wall time and survives delete/re-insert. Candidate keys include the episode.
- One poster: S5 makes the notifier helper the only poster, also while the shell is open, so there is
  no shell-side claimant and no claim command on the wire.
- Unavailable candidates wait durably in `exhausted` after the bounded attempts; C15 signals
  `subscribeAvailable` on installation/recovery to resume them. The needs-you view exposes
  `deliveryIssues` and annotates affected item context, including failures with no item.
  Retry delays grow exponentially (1 second, 2 seconds); availability resets the budget.
- Attempts: at most 3 for `failed` / `poster_timeout` / `poster_unavailable`; permission results do not
  consume attempts, the candidate stays `pending` until `notificationPermission` becomes `authorized`
  or `provisional`, then it is posted once if still relevant. Permission observations carry a
  source-lifetime epoch; revisions are ordered only within that epoch, so a restart cannot strand
  pending candidates. Workers sharing a source share its epoch.
- Alternative: an outbox effect `notification.deliver`. Rejected: the outbox's `in_flight` semantics
  (unknown after a crash, never resent) are the wrong model when a repeat is harmless; with the
  identifier equal to the key, macOS replaces a re-posted notification (S5: same identifier replaces).

### D5. `notifyWhen` becomes named predicates
- The protocol's conditional notify rules are used as is: `task.blocked` only with reasons
  `owner_input`, `merge_conflict`, `remote_diverged` (G-16); `task.awaiting_merge` with predicate
  `ci_green` or reason `ci_failed` (G-15). Predicate ids are code-defined in the protocol (Slice 1:
  `ci_green`); an unknown predicate notifies and audits a warning: a spare notification is cheaper than
  silence (P1).
- Alternative: hard-code per state. Rejected: Slice 2 adds `job.*` states; data-driven rules keep
  the completeness test (every `notify: true` state) meaningful.
- The protocol owns the predicate ids and parity with `status.json` `notifyWhen` (INV-PROTOCOL-001).

### D6. Bodies carry no agent text
- Title = registry entity label plus a validated OpenSpec change identifier (lowercase letters, digits
  and hyphens, at most 80 characters); invalid/free-form names use the code-owned 躬行 fallback; body = registry label (+ reason copy) from code templates. Agent
  messages, commands and question text can contain secrets and appear on a locked screen.
- Alternative: include a redacted excerpt. Rejected for v1: the benefit is small (the owner opens the
  app to act) and redaction is a filter, not a proof (INV-CRED-001 relies on exact-match values the
  filter may not hold for text from another process).

### D7. Failed and late states notify but do not count
- The count answers "what is waiting on me": states of kind `needs_owner` and `unknown` produce
  items. `failed`, `done`, `late` produce candidates (they notify per the registry) but no item,
  matching overview §6 (attention kind "—"). Open question 1.

### D8. Suppression in the core; shell reports presence
- The shell sends `presence{focused, visible: [{entity, id}]}` (protocol frame, no receipt) whenever
  window focus or the set of on-screen items changes. Screens register visible items through
  `registerVisibleItems(ids)`, the visible subjects registry of C4's frame (batch 1.1), which C14's screens call; nobody registered means "not visible".
  Approval cards register both subject ids: `task/origin.taskId` and `approval/subject.id` when
  the explicit approval exists; task-only cards register the task until takeover. This works in
  all three arrival orders and keeps earlier final suppression intact. The presence protocol's
  state-entity enum excludes attention items, so an attention-item id is not used on the wire.
- The worker suppresses a candidate iff some connected shell's latest presence is `focused: true` and
  lists the candidate's entity id (`states.md` §3). No connected shell, or a disconnect, means not
  focused. Presence expires after 30 seconds; the shell refreshes every 10 seconds and retries
  failed sends after 1 second. Fresh focused visibility is final evidence the owner has seen the
  event (`states.md` §3; lead decision N2). The worker persists `suppressed` once, excludes it from
  future drains and timers, and never posts it after app switches or restarts. There is no periodic
  durable recheck. Stale or unconfirmed visibility cannot finalize suppression: a still-eligible
  candidate posts once the freshness bound has elapsed. This supersedes the round-one provisional
  suppression of already-seen events; no recheck timer is needed for those final decisions.
- Alternative: keep suppression in the shell. Rejected: the shell no longer posts (S5 recommendation
  2), and a shell-side decision would need a claim command and a second poster race.

### D9. Shell part: banner, onboarding, badge
- `apps/shell/src/notifications/`: `presence` (focus via the Tauri window API, visibility store),
  `permission` (reads `settings.notificationPermission`; `denied` or `not_determined` shows the banner
  with a button to the System Settings notifications pane), `onboarding` (a step that calls
  `notifier_request` through an injected `NotifierRequestPort`; fake until C15), `badge`
  (`set_badge_count`, no clearing on disconnect).
- The first prompt blocks until answered (S5 gotcha 3), so only this step waits on it, while the owner
  is present; nothing in the core waits on a permission answer.

## Interfaces consumed

| From | Needs |
|---|---|
| C0 | Registry data: entities, states, `notify` rules and predicate ids, reasons; `question` entity (G-18) and topic `questions`; `presence` frame; `settings.notificationPermission`; `question.resend`; typed errors (`stale_origin`, `invalid_args`, `conflict`) |
| C1 | Transition observer in `commit()`; receipts; audit rows; outbox with preconditions; table migrations registered per module; change stream rows for `attention_items` and `notification_candidates` |
| C3 | `redact(text)` |
| C4 | `core.*` state; banner component; `StatusIndicator`; owner-channel bridge (also carries `presence`); stale stamp |
| C5 (peer, no dependency) | Delivers `presence` frames and disconnect notices per connection to a presence sink; C16's `modules.ts` wires it to C10's `PresenceSink` port (tests use a fake) |
| C15 (later batch, implements ports defined here) | Real `NotificationPoster` (notifier helper) and `NotifierRequestPort` (`notifier_request`) |
| C11 / C12 / C13 (later batches, implement ports defined here) | `OriginResolver` per kind; delivery effects; item reopen on `delivery_failed` (C13, approvals and questions) |
| C4 | Visible subjects registry (`registerVisibleItems`, focus store) read to build `presence`; banner host |
| C14 (peer, no dependency) | Registers its on-screen items in C4's registry |

Provided: `raiseItem`, `closeItem`, `attention.answer`, `needsYouCount()` query and topic, the
notification worker, the `NotificationPoster` port (implemented by C15) with its result enum, the
`NotifierRequestPort` used by the onboarding step (implemented by C15), the `PresenceSink` port (fed by C5 through C16's wiring); it reads (does not provide) C4's `registerVisibleItems` registry.

## Synthetic U2 acceptance corpus (owner direction 2026-12-11)

Task 2.5 uses only committed `scripts/baseline/out/baseline.json` aggregates. The 27 scripted,
in-process fake-agent transcripts are not historical messages. Repository buckets match
`evalInventory.U2.byRepo` (5/1/16/5); 26 notice delays preserve seven zeros, nearest-rank median 2,
p90 6 and maximum 9, with one unmapped value kept null. These are event counts, not elapsed time.
The seven lane-question authorizations insert `task.waiting_approval` and `approval.pending`
together; the other 20 use `question.pending`.
The 16 synthetic lane labels stay within their assigned repository buckets.

The six action-class weights describe a larger 31-question/grant population, so the corpus uses
largest-remainder allocation to 27 cases (5/10/3/4/2/3). No historical U2 category cross-tabulation
is claimed. Wording, ordering, lane allocation, cross-category correlations and values between
the reported delay quantiles are invented. Tests verify both these aggregate constraints and the
acceptance counts through actual store commits, candidate snapshots, poster calls and the outbox send gate.
Notice delay is measured at the first item observation relative to coordinator event count; journey
progress asks are captured from actual owner store commands, with an injected-poll negative control, including
stale-before-answer and stale-before-send variants. No private baseline data is accessed.

## Risks / Trade-offs

- [Do Not Disturb or Focus hides banners] → undetectable; the count and badge are the fallback.
- [Known performance limitation: observer reads grow with history] → task 5.6 is deferred by the
  lead decision on 2026-12-11; the store is not changed in C10. Registry-unrelated transitions
  perform zero attention reads. For a relevant question transition, the diagnostic returns 7 rows
  with 1 prior question and 202 rows with 40 prior questions, using 8 read calls in both cases
  (`bun test apps/core/src/attention/observer-cost.test.ts`). This measures unbounded row decoding,
  not bounded-read acceptance. `ReadContext.list/records` have no indexed predicate/limit;
  `get/record` accept only primary keys. Same-round shared-request leader selection needs peers
  whose observer writes are not yet applied, so a committed-view cache cannot replace those reads.
  Follow-up order: a separate store change adds bounded/indexed transactional lookups; once that
  lands, C10 switches its peer/item/candidate reads to that API and adds bounded-read assertions
  against growing history. Until then, task 5.6 stays unticked as an accepted performance limitation.
- [Shell presence lags the screen] → suppression errs towards posting; one extra banner, never a
  missed one.
- [Dock badge without a window] → badge needs the app running; closed-shell badge is out of scope.
- [Reopening an answered item on delivery failure bends "one item per request"] → the id and dedupe
  key are unchanged, so the invariant (one owner-facing item per request) holds; the reason is audited.

## Open Questions

1. Should a `failed` task count toward the needs-you badge? Proposed: no (the owner can only retry or
   discard, nothing is waiting for a decision); it still notifies. Owner to confirm.
2. G-18 (`question` entity) is a protocol gap approved by the owner 2026-12-10; if rejected, question items fall
   back to `task.blocked(owner_input)` and the card loses its sending/answered/failed words.

## Notification activation ownership (review #10)

Notification clicks require the native helper activation path and the assembled shell navigation.
C10 supplies items and notifications but owns neither of those paths. The click requirement moves
unchanged to C15's Click behavior (oldest open item selected, no answer/resolution); C16 verifies
that behavior through the composed application. C15 task 1.2 and C16 task 8.1 explicitly retain
acceptance. No click implementation or completion is claimed by C10.
