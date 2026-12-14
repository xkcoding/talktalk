# C15 macOS notification acceptance

The lead runs the commands with the owner at the Mac. Start in the root of this worktree.
The signed onboarding build passed the single-banner check on 2026-12-13 at 20:04.
Use that same build. Rebuilding can change its ad hoc identity.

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
   Keep only cropped evidence of 躬行. Exclude unrelated notifications and private content.

## 1.2 · Click to relaunch

1. Record the starting screen, open item count and oldest open item if available. In an
   assembled shell with multiple items, note their order and states. The onboarding build
   has no queue. Record unavailable observations explicitly.
2. Quit 躬行 with Command-Q. Confirm neither process check prints a PID. If one does, identify
   the existing run before proceeding. Do not kill unrelated processes.

   ```sh
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   bash apps/notifier/owner-check.sh --banner
   ```

3. Wait for `Request accepted` and the return of the shell prompt. Look for the top-right
   dark tile, **躬行 · 通知验证** and **通知测试已完成，等待你确认。** Click the body of
   this new banner once while visible. Do not use a menu action or manually open the app.
   If it expires, record the miss and repeat with a fresh banner.
4. Record whether the enclosing app came forward, the landing screen and any unexpected
   window or prompt. Check the process list immediately after launch and again after the
   helper's 10-second fallback timeout. Expect one shell PID and no helper PID.

   ```sh
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   sleep 11
   pgrep -x talktalk-shell
   pgrep -f Notifier.app
   ```

5. Confirm the click alone did not answer, resolve or otherwise mutate an item. If notification
   activation is recognized, verify the needs-you queue opens at the oldest remaining open
   item, or shows the empty state when none remain. Record before/after counts, selected
   item, process results, screenshots and any unobservable checks for D6. Today's absolute
   path launch carries no origin marker. Landing on onboarding cannot prove queue routing.
   Leave 1.2 unchecked until the lead has reviewed the evidence.
