# Proposal: notify-when-shell-closed (C15)

**Stage:** 05 (acceptance criteria). Slice 1, batch 1.3. Depends on spike S5 (run 2026-12-10, `spikes/s5-closed-shell-notify/REPORT.md`) and C10 `attention-notifications`.

## Why

The core outlives the shell (ADR 0001), so decisions and results will arise while no window is open.
A notification that exists only while the shell runs would leave exactly the failure the owner
already suffers: finding out by asking (vision P1, U2; U5 "delivered on time, or the user is told
why not"). Overview OD8 left the mechanism to spike S5. S5 passed both candidates and recommends
option (d): a notifier helper app inside the bundle, exec'd directly by the core, as the **only**
poster, also while the shell is open (S5 "Recommendation for C15"). This change builds that helper
and the core's poster that drives it.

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
unverified; S5 verified both options on a spike build, not on the product bundle.

## What changes

- **Notifier helper app** (`apps/notifier/**`): an `LSUIElement` app named and iconed like the
  product, bundle id `<bundle id>.notifier`, written in Rust (ADR 0001: no Swift) with
  `objc2-user-notifications` (S5: worked first time). Modes: `notifier post --id <dedupeKey> --title
  … --body …` (reads authorization first, adds one request with that identifier, exits), `notifier
  status` (prints the authorization state), `notifier request` (asks macOS once; only from the shell).
  Denied or not determined → a distinct exit code and nothing posted (S5: `add()` succeeds silently
  when denied). Nested in the bundle, signed inside-out.
- **Core poster** (`apps/core/src/attention/closed-shell/**`): the real `NotificationPoster` that C10's
  notification worker calls. It execs the helper directly by absolute path inside the core's own
  bundle (no `open`; S5: direct exec is the fastest path and works from a LaunchAgent), maps exit
  codes to results, and records the authorization state in the `settings` row field
  `notificationPermission` (protocol).
- **Shell permission request** (`apps/shell/src-tauri/src/notifier/**`): one Tauri command
  `notifier_request` that runs the nested helper's `request` while the owner is present (C10's
  onboarding step calls it through an injected port). Never awaited from the background (S5 gotcha 3).
- **First apply tasks verify the two S5 gaps** on the product bundle: nested placement registers the
  helper's own id and posts; a banner click relaunches the helper and it opens the main app.
- **Fallback (b)** (hidden shell launch) only if nested placement fails: the apply stops and the owner
  approves a follow-up (design D7).

## Capabilities

### New Capabilities
- `closed-shell-notifications`: posting notifications as the app through the notifier helper whether
  or not the shell runs, under C10's candidate, suppression and content rules.

### Modified Capabilities
- None. (C10 defines candidates, suppression and content; this change supplies the poster.)

## Scope and explicit non-goals

In scope: the helper app, its bundle placement and signing, the core poster and exit-code mapping,
the permission state, the shell's `notifier_request` command, click relaunch, failure handling.

Non-goals:
- Suppression, candidates, content composition, the in-app denied banner and the onboarding step UI
  (C10).
- A dock badge with no app running (not possible), notification actions or inline replies, sound,
  per-item deep links beyond bringing the app forward.
- Waking the Mac or posting while it sleeps (a LaunchAgent does not run then); catching up after wake
  is C18's schedule logic and shows as `late(asleep)`.
- IM or any non-macOS channel (vision §6).
- Detecting Do Not Disturb or Focus modes (not detectable); the needs-you count remains the fallback.
- Module registration: C16 registers this module in `apps/core/src/modules.ts`; this change exports it.

## Owned paths

`apps/notifier/**`, `apps/core/src/attention/closed-shell/**` (C10 owns the rest of
`apps/core/src/attention/**`; declared), `apps/shell/src-tauri/src/notifier/**`. Declared exceptions in
files owned by others, one line or entry each: the `bundle.macOS.files` entry for the helper in
`apps/shell/src-tauri/tauri.conf.json` (C4), the `notifier_request` registration line in
`apps/shell/src-tauri/src/main.rs` (C4), the `apps/notifier` member line in the root `Cargo.toml` and
the resulting `Cargo.lock` update.

## Guardrails and human review points

- Authorization scope: the poster may only (a) exec the one helper binary inside the core's own bundle
  whose bundle id is `<bundle id>.notifier` and whose signature matches the app's, (b) pass it an
  identifier, a title and a body composed by C10, and (c) report the result to C10. It decides nothing
  about the owner's items. Uncertainty (helper missing, identity mismatch, unknown exit code, timeout)
  resolves to not posting, a recorded reason on the candidate, and the item staying in the needs-you
  count.
- The notification permission is requested only from the shell while the owner is present; the
  owner approves it once (one permission row, for the helper id).
- Human checkpoints: the owner confirms the nested-placement and click results of tasks 1.1–1.2; if
  nested placement fails, the owner decides on fallback (b) before anything else is applied.

## Success criteria

See `specs/closed-shell-notifications/spec.md`, "Acceptance metrics": over 20 trials with the shell
closed and 20 with it open but unfocused, 0 focus changes, 0 windows or Dock tiles, 0 prompts after the
first approval, 0 duplicates, 20 of 20 app-attributed, 0 candidates left without a recorded result.

## Security considerations

- Posting content is the code-composed title and body of C10 (no agent text); on a locked screen it
  shows only change name and state words.
- The helper receives an identifier, a title and a body on argv, nothing else; it holds no owner
  token, opens no socket to the core and reads nothing from the control directory (INV-CLOSED-001).
- The helper path is derived from the core's own executable path, never from configuration text or
  candidate content; it is run by absolute path with an explicit environment.
- Signing: files placed with `bundle.macOS.files` are copied, not re-signed, so the helper is signed
  first and the app last (`spikes/s3-core-packaging/REPORT.md`, signing notes; S5 recommendation 4).
- Permission is keyed by bundle id: S5's ids (`dev.talktalk.spike.s5.*`) are never reused, and the
  product ids are fixed after release (S5 recommendation 7).
- No credentials are involved; nothing is read from other apps' data directories (AGENTS N1).

## Risks and dependencies

- Nested placement and banner-click relaunch are S5 gaps; if placement fails, fallback (b) costs a
  WebView cold start per post (~0.4–0.5 s, Dock tile while running; S5 measurements).
- The root Cargo workspace forbids `unsafe_code`; `objc2-user-notifications` calls need `unsafe`.
  The helper crate's lint policy is an owner/lead decision (design Open Questions).
- Needs from other changes: C10's notification worker and `NotificationPoster` port, the onboarding
  port and the denied banner; C0's `settings.notificationPermission` field; C4's `tauri.conf.json` and
  `main.rs` (declared one-line exceptions); C16 registers the module.
