# C15 macOS notification acceptance

The lead runs the commands with the owner at the Mac. Start in the root of this worktree.
The signed onboarding build passed the single-banner check on 2026-12-13 at 20:04.
The 2026-12-14 rebuild reported `not_determined` until the lead repaired the stale
LaunchServices registration with owner approval. The same build then reported `authorized`.
Run the read-only registration check under 1.2 before invoking the helper. Keep the build
unchanged during the checks.

## Before either check

1. Unlock the display. Turn off Focus and stop mirroring or sharing. Close Notification Center.
   In System Settings → Notifications → 躬行, confirm Allow Notifications, Desktop,
   Notification Center and Lock Screen are on, with Temporary selected. Note any difference
   before testing. Leave the signing identity and existing permission intact.
2. Record the time, macOS version and build fingerprints. Check both identifiers and both
   ad hoc signatures. Expect `status=authorized` in the owner's GUI session.

   ```sh
   app="$PWD/target/release/bundle/macos/talktalk.app"
   sw_vers
   bash apps/notifier/owner-check.sh --status
   shasum -a 256 "$app/Contents/MacOS/talktalk-shell" \
     "$app/Contents/Helpers/Notifier.app/Contents/MacOS/notifier"
   ```

3. If the app is missing, the seal fails or the state differs, record the command output and
   stop this run. For a first-use check on an undetermined grant see task 5.2 below.
   Capture only the relevant 躬行 area. Exclude unrelated apps, notifications and private
   content at capture time. Never include other apps' IDs, names or window titles in logs,
   screenshots or notes.

## 1.2 · Click to relaunch

1. **Read-only registration check.** Run this from the worktree root before the status
   check above. The first command checks disk placement. The pipeline lists every
   LaunchServices path for exactly `dev.talktalk.shell.notifier`. Never save the raw dump.

   ```sh
   set -o pipefail
   lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
   nested="$PWD/target/release/bundle/macos/talktalk.app/Contents/Helpers/Notifier.app"
   bash apps/notifier/bundle.sh --check
   "$lsregister" -dump | bun apps/notifier/registrations.ts
   ```

   Expect one `OK` at the nested path and exit 0. `MISSING` flags a path absent on disk.
   `UNEXPECTED` flags a different path, including another worktree. Pause on any failure,
   including zero or multiple records. Record the filtered output before any repair.
   On a fresh install, capture this result before manual registration for C16 6.1.

   **Owner-only repair, optional.** These commands change LaunchServices. Only the owner
   may run them. For the observed stale record, first verify the printed path matches
   `$stale` below, the file is gone and the nested helper exists. Leave other worktrees
   alone. Skip the unregister command if there is no stale record.

   ```sh
   stale="$PWD/target/notifier/Notifier.app"
   "$lsregister" -u "$stale"
   "$lsregister" -f "$nested"
   bash apps/notifier/owner-check.sh --status
   ```

   Repeat the read-only check and record the status. Resume the common preflight only
   with one correct registration. Require `status=authorized` before posting. Keep
   manual repair evidence separate from the unassisted fresh-install result.
2. Record the starting screen, open item count and oldest open item if available. In an
   assembled shell with multiple items, note their order and states. The onboarding build
   has no queue. Record unavailable observations explicitly.
3. Quit 躬行 with Command-Q. Confirm neither process check prints a PID. If one does, identify
   the existing run before proceeding. Do not kill unrelated processes.

   ```sh
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   bash apps/notifier/owner-check.sh --banner
   ```

4. Wait for `Request accepted` and the return of the shell prompt. Look for the top-right
   dark tile, **躬行 · 通知验证** and **通知测试已完成，等待你确认。** Click the body of
   this new banner once while visible. Do not use a menu action or manually open the app.
   If it expires, record the miss and repeat with a fresh banner.
5. Record whether the enclosing app came forward, the landing screen and any unexpected
   window or prompt. Check the process list immediately after launch and again after the
   helper's 10-second fallback timeout. Expect one shell PID and no helper PID.

   ```sh
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   sleep 11
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   ```

6. Confirm the click alone did not answer, resolve or otherwise mutate an item. If notification
   activation is recognized, verify the needs-you queue opens at the oldest remaining open
   item, or shows the empty state when none remain. Record before/after counts, selected
   item, process results, screenshots and any unobservable checks for D6. Today's absolute
   path launch carries no origin marker. Landing on onboarding cannot prove queue routing.
   Leave 1.2 unchecked until the lead has reviewed the evidence.

## 5.2 · First approval, visual attribution and settings

### First use

1. Check the initial state with `bash apps/notifier/owner-check.sh --status`. On the
   already authorized build, record **existing grant, first prompt unobserved**. Use
   original first-use evidence if available. Otherwise the lead needs a fresh, authorized
   test environment with an undetermined grant for this part. Never revoke the owner's
   grant, change bundle IDs or re-sign to manufacture that state.
2. For a genuine `not_determined` result, open the onboarding page and click **开启通知**
   once. Record whether macOS asks exactly once, the app name and icon in the prompt, and
   the owner's choice. Capture the prompt before choosing **Allow (允许)**. Recheck the
   state. Expect `authorized`. If permission is denied, stop and record the state.

   ```sh
   /usr/bin/open "$PWD/target/release/bundle/macos/talktalk.app"
   # After the owner answers the prompt
   bash apps/notifier/owner-check.sh --status
   ```

### Observe both phases

1. Quit the shell with Command-Q. Use the interactive variant from a terminal. It asks for
   observed counts. The automated run alone cannot verify icons, first approval or row count.

   ```sh
   bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20 --owner
   ```

2. Leave the shell closed and press Enter. Ignore the initial post numbered 0 for the warm
   attribution count. For each trial 1–20 capture the top-right banner and label the capture
   with the phase and trial number. Look for the dark product tile and the name 躬行. If
   macOS omits the sender, capture the corresponding Notification Center group header too.
   Keep the terminal frontmost during posting. Do not click banners. Record any missing
   banner, wrong icon or name, helper window, helper Dock tile or bounce, or additional prompt.
3. Enter the actual counts in the order requested. For the same-key series expand the last
   group and compare entries for the last trial before and after 20 re-posts. Count trials
   that leave two simultaneous entries for that key. A replacement banner by itself is
   expected. Save the expanded group and the JSON summary. Close Notification Center.
4. At the open-phase prompt, open the same build using the command above in a second tab
   at the worktree root, then switch back to the original terminal. Leave 躬行 running but
   unfocused. Press Enter and repeat steps 2–3. The shell's own window and tile are expected.
5. In System Settings → Notifications count every product row, including any separate
   helper or talktalk entry. Expect exactly one 躬行 row. Capture the row and its settings,
   enter the count and record the command exit status (`echo $?` immediately afterwards).
   Quit the test shell. Keep 5.2 open if any observation is incomplete.

### Evidence to return

| Observation | Record |
| --- | --- |
| First use | Initial and final state, prompt count, app identity, choice, screenshot or evidence gap |
| Closed and open, separately | Correct name and icon out of 20, numbered screenshots, exceptions by trial |
| Unexpected UI | Counts of windows, Dock tiles, repeat prompts and duplicate entries, with phase and trial |
| Settings | Product row count, enabled locations, style, screenshot |
| Run | Both JSON summaries, exit code and any error with its phase and trial |

## 5.1 · Automated delivery run

Start with the shell quit and the signed helper authorized. Run from this worktree in the
GUI session. This sends real local notifications. Leave the test app in the background during
the second phase and avoid switching apps during each post.

```sh
bun apps/core/src/attention/closed-shell/acceptance.ts --trials 20
```

The harness uses synthetic questions in a separate store and C10's actual worker and poster.
It checks the enclosing signature and invokes the bundled helper. Each phase posts once
to warm up, posts 20 distinct keys and re-posts the last key 20 times. The harness opens
the shell in the background for the second phase and requests termination of only the app
it launched after checking its PID and bundle path. If the shell is already frontmost
before a background trial, the harness waits for it to lose focus. It counts any focus
change during a post.

Each JSON summary records the sorted warm latencies from exec to the matching
`usernoted` delivery. The first post follows a status check and is reported separately.
A presentation event is evidence from macOS. Visual attribution and the settings row
count remain `null` until the owner checks them.

The harness compares frontmost IDs in memory. Each post and re-post reports
`frontmostChanged` and `becameTalktalk`. The latter is true when focus switches to the
shell or its notifier. Only those two exact IDs may appear in `talktalkBefore` or
`talktalkAfter`, and only when frontmost at that point. A switch between two unrelated
apps still fails the run without identifying either app. Apply the same rule to local logs.

- For each helper PID the sampler takes 40 readings of on-screen window ownership and
  regular activation policy (Dock eligibility). Very brief UI between readings can escape
  detection. The owner checklist covers visible bounces and unexpected UI.
- The automated prompt count tracks attempts to invoke `request` during the run. A
  request stops the run. Record any visible prompts separately in 5.2.
- Each re-post must update the record or remove the previous UUID for the same key.
  On macOS 26, a successful remove-and-add can report `updatedExisting: false`.
  Missing replacement evidence fails the duplicate check. Confirm the visible group
  with the owner as well.
- A missing result, missing delivery timestamp, absent warm banner presentation event,
  unexpected focus change or a helper remaining after 3,000 ms fails the automated run.
