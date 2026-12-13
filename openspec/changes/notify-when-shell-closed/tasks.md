# Tasks: notify-when-shell-closed (C15)

Tests follow ADR 0003 §2.4: the core poster is tested with a fake process runner and fake clock; the
helper's argument parsing and exit-code mapping are pure Rust tests; macOS behaviour (attribution,
focus, prompts, click) is measured by the acceptance run on a built bundle, because it cannot be
asserted in an isolated unit test. Option (d) per `spikes/s5-closed-shell-notify/REPORT.md`.

## 1. Close the S5 gaps on the product bundle

Owner decision (2026-12-12): proceed with work independent of granted permission while the
following manual checks remain open. Do not count an accepted request as a displayed banner.

- [ ] 1.1 Build a minimal helper (`status`, `post`) into the product bundle via `bundle.macOS.files`, signed inside-out with ad hoc signatures (`codesign -s -`, owner decision); try `Contents/Helpers/Notifier.app`, then `Contents/Library/…`. Verify: `codesign --verify --strict --deep "<App>.app"` exits 0, `codesign -dv --verbose=2 "<App>.app/Contents/Helpers/Notifier.app" 2>&1 | rg "Identifier=<bundle id>.notifier"` matches, and the nested executable's `status` prints a state word; manual: the owner sees one banner from `post` attributed to the app name and icon, and `design.md` D1 records "Nested placement: passed" (or "failed" with evidence, which stops the apply and goes to the owner for fallback (b)).
- [ ] 1.2 Banner click relaunch. manual: with the shell closed, the owner clicks a banner posted by the nested helper and confirms the main app opens and no helper process remains (`pgrep -f Notifier.app` prints nothing afterwards); record in `design.md` D6 whether the shell can tell the activation came from a notification. When recognized, confirm the needs-you queue opens with its oldest open item selected and no item is answered or resolved (moved from C10).

### Owner procedure for 1.1 and 1.2

**2026-12-13 follow-up.** The lead verified the existing grant and the owner confirmed
three Notification Center entries. No desktop banner was captured. On this build skip the
first-use steps below. Follow [D1's desktop checks](design.md#desktop-banner-investigation-macos-26-2026-12-13)
and resume at step 3 with the shell quit. Keep the first-use prompt and click checks open.

1. Quit any earlier talktalk shell with Command-Q. Unlock the screen, turn off Focus and
   open the already verified onboarding build from this worktree. Keep it unchanged throughout.

   ```sh
   /usr/bin/open "$PWD/target/release/bundle/macos/talktalk.app"
   ```

   Only if the build is missing, first run `VITE_NOTIFIER_ONBOARDING=1 bash apps/notifier/bundle.sh`.
   Rebuilding can change the ad hoc identity. To check the current bundle without changing
   anything, run `bash apps/notifier/owner-check.sh --status`.

2. On the 躬行 onboarding page click **开启通知** once. Capture the system prompt if it
   appears and choose **Allow (允许)**. If no prompt appears, record that fact. Do not reset
   permission or change the identity to force it. First-use approval remains unverified in
   that case. Quit the shell with Command-Q.
3. In the same repository root run the following. It verifies both signatures and identifiers,
   prints the state, and submits one test banner only for `status=authorized` with the shell closed.

   ```sh
   bash apps/notifier/owner-check.sh --banner
   ```

   Check the title **躬行 · 通知验证**, body and product icon. Capture a screenshot before
   clicking. Check the 躬行 group header in Notification Center if the banner omits the source.
   Record this evidence for D1. On error, stop and report the state, exit code and any error
   domain/code. Do not switch signing identities.
4. If a desktop banner appeared, click it after the command exits. Confirm the enclosing app opens and
   `pgrep -f Notifier.app` has no output. Record the landing screen for D6. Confirm no item
   was answered or resolved. The onboarding build has no queue routing signal. In the assembled
   shell, also check oldest-open-item selection if the activation is recognized.

## 2. Helper app (`apps/notifier/**`)

- [x] 2.1 Helper crate (workspace member): modes `post`, `status`, `request`; authorization read before `add`; exit codes 0/1/2/3/4 (design D2); click delegate opening the enclosing app; `LSUIElement`, product name and icon. Verify: `cargo nextest run --profile ci -p talktalk-notifier` (argv parsing, status-to-exit-code mapping, usage errors) and `cargo clippy --all-targets --locked -- -D warnings`.
- [x] 2.2 Helper isolation probe (no owner token, no socket, no control-directory read; argv-only inputs). Verify: `TT_REAL_SANDBOX=1 bun test apps/notifier/test/isolation.test.ts` with the sandbox probe from the testkit, named INV-CLOSED-001, and `rg -n "tt.sock|owner.sock|@talktalk/protocol" apps/notifier` prints nothing.

## 3. Core poster (`apps/core/src/attention/closed-shell/**`)

- [x] 3.1 `NotificationPoster` implementation: path from `process.execPath`, explicit env, identity check once per process, bound and kill, exit-code → result mapping, no retry. Verify: `bun test apps/core/src/attention/closed-shell/poster.test.ts` with a fake runner (missing helper, wrong identifier, hung helper, codes 0–4 and an unknown code; INV-CLOSED-003).
- [x] 3.2 Permission state: write `notificationPermission` from post results and `notifier status` (core start, new shell connection, `presence` focused, rate-limited). Verify: `bun test apps/core/src/attention/closed-shell/permission.test.ts` with fake clock and runner (denied → authorized re-posts pending candidates once through C10's worker fake; rate limit holds).
- [x] 3.3 Identifier contract: the request identifier equals C10's notification key. Verify: `bun test apps/core/src/attention/closed-shell/identifier.test.ts` (INV-NOTIFY-001 interplay: two posts of one candidate pass the same `--id`).

## 4. Shell permission request (`apps/shell/src-tauri/src/notifier/**`)

- [x] 4.1 Tauri command `notifier_request`: resolve the nested helper from the shell's bundle, run `request` asynchronously, return the state word; registered with one line in `main.rs` (declared exception). Verify: `cargo nextest run --profile ci -p talktalk-shell notifier::` (path resolution and output parsing as pure logic) and `cargo clippy --all-targets --locked -- -D warnings`.

## 5. Acceptance run on a built bundle

- [ ] 5.1 Acceptance harness: 20 trials with the shell closed and 20 with it open but unfocused; record frontmost application before and after, windows and Dock tiles, prompts, warm latency exec → `usernoted`, duplicates over 20 re-posts of one identifier, helper processes after the bound; print the spec's metrics. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20` exits 0 and prints the numbers; the PR quotes them (INV-CLOSED-002).
- [ ] 5.2 Attribution, first-use approval through onboarding, and permission rows. manual: the owner confirms from screenshots that name and icon are the app's in 20 of 20 trials, that the onboarding step asked once and later posts asked nothing, and that System Settings › Notifications lists one row for the product.
- [ ] 5.3 Failure injection: revoke permission, remove the helper, make it hang. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --failures` prints `permission_denied`, `poster_unavailable`, `poster_timeout`, no poster retry, and the item still in the needs-you count for each case.

The 2026-12-13 review keeps all of section 5 open. For 5.3, `--failures` exercises the
worker and store with a fake process runner and clock. The passing injection checks do
not establish revocation, removal or a hung process on the signed product bundle.

### Owner procedure for 5.1 and 5.2

1. After checking the click, quit the shell again. Keep Focus off. From the worktree root run
   `bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20` in a terminal.
   Start the closed phase with Enter. Do not click the trial notifications.
2. Keep the terminal frontmost. The initial post is separate. For warm posts 1–20, capture
   screenshots and count correct attribution, helper windows, Dock appearances and prompts.
   Enter each count when asked. For the next prompt, watch the last group in Notification Center
   during 20 re-posts of the same key. Record duplicates and capture the group.
3. At the open-phase prompt, use another terminal tab to run
   `/usr/bin/open "$PWD/target/release/bundle/macos/talktalk.app"` from the same root. Return
   to the original terminal, leave the shell running and unfocused, and press Enter. Repeat
   the observations in step 2.
4. Capture System Settings → Notifications, enter the product row count, and save both JSON
   summaries plus the first-use prompt outcome. Report any errors with the phase and trial
   number. Missing delivery timestamps fail the run. A first post after the status check does
   not measure a cold launch after rebuilding.

### Automated rehearsal for 5.1

`bun test ./apps/core/src/attention/closed-shell/acceptance.test.ts` exercises both phases of
the live loop through C10 with a fake runner and observations. It checks 42 distinct keys and
40 re-posts across 82 calls. The real `--trials 20` preflight in the command sandbox stopped
at `not_determined` before any post. The rehearsal supplies no macOS delivery measurements.

## 6. Gates

- [x] 6.1 Name INV-CLOSED-001..003 in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [ ] 6.2 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.

### Verification record for 6.2 (2026-12-12)

- `openspec validate --all --strict` passed 18/18. The branch commit check passed.
- `bun run check:fast` failed twice. The second run (seed 1445323459) passed 1,705 tests.
  One existing INV-NOTIFY-004 suppression case took 5,043 ms against a 5,000 ms limit.
  The first run had three INV-ATTN-001 timeouts. Both files passed together in isolation
  (17/17). The six changed test files passed ten repetitions in each fast run.
- `bun run check` with design dependencies passed 17/18 steps on both runs, including
  `design:verify` and Rust. The second run (seed 984946602) passed 2,474 tests and timed
  out in eight cases across interleaving, suppression, the registry and testkit root cleanup.
  The wide-directory fixture also reported a null child exit code. The registry passed
  during 6.1 but timed out again alongside interleaving. No test limits were changed.
  The lead attributed the isolated timeouts to concurrent machine load and deferred new
  full gate runs to the lead and CI. Leave 6.2 open until those runs pass.
