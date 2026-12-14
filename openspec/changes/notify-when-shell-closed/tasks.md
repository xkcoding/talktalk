# Tasks: notify-when-shell-closed (C15)

Tests follow ADR 0003 §2.4: the core poster is tested with a fake process runner and fake clock; the
helper's argument parsing and exit-code mapping are pure Rust tests; macOS behaviour (attribution,
focus, prompts, click) is measured by the acceptance run on a built bundle, because it cannot be
asserted in an isolated unit test. Option (d) per `spikes/s5-closed-shell-notify/REPORT.md`.

## 1. Close the S5 gaps on the product bundle

Owner decision (2026-12-12): proceed with work independent of granted permission while the
following manual checks remain open. Do not count an accepted request as a displayed banner.

- [x] 1.1 Build a minimal helper (`status`, `post`) into the product bundle via `bundle.macOS.files`, signed inside-out with ad hoc signatures (`codesign -s -`, owner decision); try `Contents/Helpers/Notifier.app`, then `Contents/Library/…`. Verify: `codesign --verify --strict --deep "<App>.app"` exits 0, `codesign -dv --verbose=2 "<App>.app/Contents/Helpers/Notifier.app" 2>&1 | rg "Identifier=<bundle id>.notifier"` matches, and the nested executable's `status` prints a state word; manual: the owner sees one banner from `post` attributed to the app name and icon, and `design.md` D1 records "Nested placement: passed" (or "failed" with evidence, which stops the apply and goes to the owner for fallback (b)).
- [ ] 1.2 Banner click relaunch. manual: with the shell closed, the owner clicks a banner posted by the nested helper and confirms the main app opens and no helper process remains (`pgrep -f Notifier.app` prints nothing afterwards); record in `design.md` D6 whether the shell can tell the activation came from a notification. When recognized, confirm the needs-you queue opens with its oldest open item selected and no item is answered or resolved (moved from C10).
  Deferred by owner decision 2026-12-14; not a merge blocker. Evidence so far: lead screen capture 2026-12-13 20:04 shows the banner titled 躬行 · 通知验证 with the product tile (status=authorized); first-use prompt unobservable on the already authorized build.

### Owner procedure for 1.1 and 1.2

**2026-12-13 20:04.** The owner and lead confirmed the attributed desktop banner after
selecting Desktop and Temporary in 躬行 notification settings. See [D1](design.md#desktop-banner-investigation-macos-26-2026-12-13).
Use the [click checklist](README.md#12--click-to-relaunch) for 1.2. With the current grant,
skip the onboarding steps and use the signed build unchanged.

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

- [x] 5.1 Acceptance harness: 20 trials with the shell closed and 20 with it open but unfocused; compare frontmost IDs in memory and report focus changes without identifying other apps. Record windows and Dock tiles, prompts, warm latency exec → `usernoted`, duplicates over 20 re-posts of one identifier, helper processes after the bound; print the spec's metrics. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20` exits 0 and prints the numbers; the PR quotes them (INV-CLOSED-002).
- [ ] 5.2 Attribution, first-use approval through onboarding, and permission rows. manual: the owner confirms from screenshots that name and icon are the app's in 20 of 20 trials, that the onboarding step asked once and later posts asked nothing, and that System Settings › Notifications lists one row for the product.
  Deferred by owner decision 2026-12-14; not a merge blocker. Evidence so far: lead screen capture 2026-12-13 20:04 shows the banner titled 躬行 · 通知验证 with the product tile (status=authorized); first-use prompt unobservable on the already authorized build.
- [x] 5.3 Failure injection: revoke permission, remove the helper, make it hang. Verify: `bun apps/core/src/attention/closed-shell/acceptance.ts --failures` prints `permission_denied`, `poster_unavailable`, `poster_timeout`, no poster retry, and the item still in the needs-you count for each case.

**5.3 verified on 2026-12-13.** The CLI verifies the real bundle, injects a prior grant,
then substitutes child exits 3 and 4, a missing file lookup and a sleeping child at the
process boundary. Each fault left one pending item with a recorded result and zero poster
retries. The timeout killed and reaped one child (exit 137). The owner grant and signed
files remained intact. Reproduce with the CLI above or run
`TT_NOTIFIER_ACCEPTANCE=1 bun test ./apps/core/src/attention/closed-shell/injection.test.ts`.

### Owner procedure for 5.1 and 5.2

Use the [owner checklist](README.md#52--first-approval-visual-attribution-and-settings)
for the interactive run, first-use evidence, numbered screenshots and settings row count.
The command is `bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20 --owner`.

### Live verification for 5.1 (2026-12-13)

`bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20` exited 0 in the
owner's GUI session with the same signed bundle as 1.1. Each phase excludes its first
post after preflight from the warm distribution.
No rebuild took place, so these first posts do not measure cold launch after a rebuild.

| Shell | First (ms) | Warm median (ms) | Banner events | Same-key replacements |
| --- | ---: | ---: | ---: | ---: |
| closed | 138 | 132.5 | 20/20 | 20/20 |
| open but unfocused | 129 | 128.5 | 20/20 | 20/20 |

Warm exec to `usernoted` in ms, sorted. The ad hoc median limit is 223.5 ms.

- closed — 126, 126, 126, 127, 127, 127, 128, 128, 131, 132, 133, 133, 133, 133, 134, 134, 135, 139, 139, 142.
- open but unfocused — 120, 124, 125, 125, 125, 126, 126, 126, 127, 127, 130, 130, 130, 131, 131, 132, 133, 137, 139, 143.

Both phases had zero frontmost application changes, sampled helper windows or regular
Dock activation policies, authorization requests, duplicate records, missing candidate
results and surviving helpers at 3 seconds. The sampler took 40 readings per helper PID.
See the [probe limits](README.md#51--automated-delivery-run). Visual identity, first-use
approval and the settings row count remain open in 5.2.

An earlier attempt stopped when the shell was frontmost before a post. Another exited 1
when focus changed between unrelated apps during closed trial 15. The harness waits for
the shell to be in the background before posting and still fails changes during a post.
The table uses only the final run of 82 posts.

The public-report privacy regression is verified separately with
`bun test ./apps/core/src/attention/closed-shell/acceptance.test.ts -t "every report keeps"`.
It checks all 124 per-post report entries across both phases, including warm-up and
re-posts. Replaying the two complete 82-post runs with sanitized observations preserved
both sets of phase summaries, including the failure on closed trial 15. No new desktop
notifications were needed for this reporting check.

## 6. Gates

- [x] 6.1 Name INV-CLOSED-001..003 in test titles. Verify: `bun test packages/protocol/test/invariant-registry.test.ts` (after C0 registers them from this spec).
- [x] 6.2 Final gates. Verify: `openspec validate --all --strict` and `bun run check:fast` both exit 0.

### Verification record for 6.2 (2026-12-13)

- `openspec validate --all --strict` passed 18/18 and `bun run check:fast` exited 0.
  Format, lint, type checking, affected tests, ten repetitions of seven changed test
  files and Rust passed. The gate skipped CSS motion because no CSS changed.
- `committed --config committed.toml origin/main..HEAD` passed. No timeouts changed.
  The lead and CI retain the separate full `bun run check` rerun.

### Earlier gate attempts (2026-12-12)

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
  full gate runs to the lead and CI.

## 7. Post-rebase review (2026-12-14)

- [x] 7.1 A. Leave only the nested helper on disk in this build. Verify: `bash apps/notifier/bundle.sh --check`. On 2026-12-14 the lead repaired the stale registration with owner approval and confirmed `status=authorized` (design D6). Fresh-install registration remains open for 1.2 and C16 6.1.
- [x] 7.2 B. Reject control characters in every post field before checking helper availability. Verify: `bun test apps/core/src/attention/closed-shell/poster.test.ts -t "control characters"`.
- [x] 7.3 C. Isolate throwing availability listeners from the helper result and other listeners. Verify: `bun test apps/core/src/attention/closed-shell/poster.test.ts -t "throwing availability listener"`.
- [x] 7.4 D. Document same-key replacement after an ambiguous timeout and the limit of the banner evidence. Verify: `rg -U "one Notification Center entry[\s\S]*second banner.*not measured" openspec/changes/notify-when-shell-closed/design.md`.
- [x] 7.5 E. Document ad hoc attribution and the launch context of the 5.1 measurements. Verify: `rg -U "bound only to the bundle ID[\s\S]*terminal-launched Bun[\s\S]*launchd agent remains unverified" openspec/changes/notify-when-shell-closed/design.md`.
- [x] 7.6 F. Check all LaunchServices helper paths read-only, document owner-only repair and carry the fresh-install risk into 1.2 and C16 6.1. Verify: `bun test apps/notifier/test/registrations.test.ts` and `rg "lsregister.*-dump" openspec/changes/notify-when-shell-closed/README.md`.
- [x] 7.7 G. Reject Unicode control and format characters before helper access and stop C10 retries for invalid content. Verify: `bun test apps/core/src/attention/closed-shell/poster.test.ts apps/core/src/attention/closed-shell/identifier.test.ts apps/core/src/attention/candidate.test.ts`.
