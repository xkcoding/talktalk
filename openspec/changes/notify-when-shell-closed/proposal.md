# Proposal: notify-when-shell-closed (C15)

**Stage:** 05 (acceptance criteria). Slice 1, batch 1.3. Depends on spike S5 (not run yet) and C10 `attention-notifications`.

## Why

The core outlives the shell (ADR 0001), so decisions and results will arise while no window is open.
A notification that exists only while the shell runs would leave exactly the failure the owner
already suffers: finding out by asking (vision P1, U2; U5 "delivered on time, or the user is told
why not"). C10 posts while the shell is open; this change adds the path used when it is closed.
Overview OD8 left the mechanism to spike S5 because the two candidates trade differently on
attribution, prompts and focus, and neither has been measured.

Serves `docs/product/vision.md`: P1 (speak only when a human action is needed, never require polling),
P9 (no focus stealing, no extra prompts), U2 (a decision reaches the owner once, in context) and U5
(the owner is told why a scheduled flow did not deliver).

## Current workflow and baseline

Nothing notifies the owner when a lane blocks or finishes unless a coordinating session is open: the
only trace of any notification in 60 days is 15 herdr `notification.show` calls in early November
(`B:lanes.herdr.notificationShowOk`, `docs/product/current-state.md` §9 Q10 asks whether anything else
exists). The weekly digest failed silently 3 times, each found by the owner asking days later
(`B:digest.silentFailuresIncludingMissedCycles`); the owner asks for progress by hand 55 times
(`B:statusPolls.manualPolls`). Overview risk R-A3: notifications with the shell closed are
unverified.

## What changes

- A **core-side closed-shell notifier** (new `apps/core/src/attention/closed-shell/**`): sees that no
  shell is connected, claims the pending candidate through C10's protocol and hands it to the
  selected path.
- **The selected path**, chosen by the S5 report between two candidates, both specified here:
  - **(b) hidden shell launch**: the core runs `open -g -j` on the shell in a notify-only mode that
    shows no window, posts, and exits.
  - **(d) notifier helper app**: a tiny helper application inside the bundle with its own bundle
    identity that posts and exits.
- **Acceptance criteria common to both**: app-attributed, no focus change, no extra prompt after the
  first approval, no duplicate with the shell path, never silently dropped, bounded process lifetime.

## Capabilities

### New Capabilities
- `closed-shell-notifications`: posting a pending notification candidate when the shell is not
  running, under the same claim, content and one-per-event rules as the open-shell path.

### Modified Capabilities
- None. (C10 defines candidates, claim and content; this change only supplies another poster.)

## Scope and explicit non-goals

In scope: the trigger, the claim, the chosen path, the helper or notify-only mode, click handling,
failure handling.

Non-goals:
- Choosing the path: S5 does, by measurement. This proposal fixes the criteria and the tie-break.
- A dock badge with no app running (not possible), notification actions or inline replies, sound,
  per-item deep links beyond bringing the app to the queue.
- Waking the Mac or posting while it sleeps (a LaunchAgent does not run then); catching up after wake
  is C18's schedule logic and shows as `late(asleep)`.
- IM or any non-macOS channel (vision §6).
- Detecting Do Not Disturb or Focus modes (not detectable); the needs-you count remains the fallback.

## Guardrails and human review points

- Authorization scope: the closed-shell notifier may only (a) claim a pending candidate as poster
  `closed-shell`, (b) start the one executable it was configured with for the selected path, taken
  from the core's own app bundle, and (c) report the result. It decides nothing about the owner's
  items. It starts nothing when the candidate is not pending or has expired. Uncertainty (the
  executable is missing, its signature or bundle id differs, the launch result is ambiguous) resolves
  to not posting, a recorded reason on the candidate, and the item staying in the needs-you count.
- The owner reviews the S5 report and approves the choice before this change is applied (S5 is a
  prerequisite in overview §11.1, batch 1.0).
- First use of the chosen path asks macOS for notification permission once; the owner approves it.

## Success criteria

See `specs/closed-shell-notifications/spec.md`, "Acceptance metrics": over repeated trials with the
shell closed, 0 focus changes, 0 extra prompts after the first approval, 0 duplicates, 100%
app-attributed, and 0 candidates left pending without a recorded reason.

## Security considerations

- Posting content is the code-composed title and body of C10 (no agent text); on a locked screen it
  shows only change name and state words.
- Path (d): the helper receives the text to post and an identifier, nothing else; it holds no owner
  token and has no connection to the owner socket (INV-CLOSED-001). It is signed in the bundle before
  the app (spike S3 report, signing notes: files placed with `bundle.macOS.files` are only copied by Tauri, so they are signed first and the app last).
- Path (b): the shell in notify-only mode is the shell, but may execute only claim and report
  commands and creates no window (INV-CLOSED-002).
- `open` is run by absolute path (`/usr/bin/open`) on a bundle path derived from the core's own executable path, never from configuration text or candidate content.
- No credentials are involved; nothing is read from other apps' data directories (AGENTS N1).

## Risks and dependencies

- S5 has not run; its report may find neither path acceptable (see design D1 for the fallback).
- Notification permission is per bundle identity: path (d) needs its own grant, path (b) shares the
  shell's.
- Path (b) cold-starts the WebView app (spike S2 measured a 1.8 s unoptimized cold start and 178 MiB
  idle footprint), path (d) adds one more signed binary to the bundle (ADR 0001: no Swift; Rust only).
- Needs from other changes: C10's candidate table and claim commands, C5's connected-client registry
  (client kind from `hello`), `apps/core/src/modules.ts` registration
  by C16, and an ownership grant for `apps/core/src/attention/closed-shell/**` (design, Open Questions).
