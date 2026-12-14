# Design: notify-when-shell-closed (C15)

Sources: `spikes/s5-closed-shell-notify/REPORT.md` (verdict, measurements, gotchas, "Recommendation for
C15", gaps); `docs/architecture/overview.md` §2.11 (attention and notifications, OD8), §11.1 (S5 row),
§11.2 (C15 row), §12.5 R-A3; `design/system/states.md` §3 (one notification per event, no secrets,
suppression rule); ADR 0001 §4 (core as LaunchAgent; Rust and TypeScript only); `spikes/s3-core-packaging/REPORT.md`
(signing notes: `bundle.macOS.files` are copied, not re-signed, so they are signed first); Apple
`UNUserNotificationCenter` (`getNotificationSettings`, `add`, `requestAuthorization`) as exercised by S5.
Spec: `specs/closed-shell-notifications/spec.md`.

## Context

- C10 owns candidates (`pending`, `claimed`, `posted`, `suppressed`, `expired`), the core's
  notification worker (claim with lease, suppression from shell `presence`, attempt bound), content
  composition, the onboarding step UI and the denied banner. It calls a `NotificationPoster` port;
  until this change lands the port is an in-memory fake.
- The core is a LaunchAgent started from `<App>.app/Contents/MacOS/talktalk-core`; it can derive the
  app bundle from its own executable path. S5 showed that direct exec of a helper app and `open -g -j`
  both post from a classic LaunchAgent running a compiled Bun binary.

## Goals / Non-Goals

**Goals:** one poster for every notification, attributed to the app, with no focus change, no window
and no background prompt; a denied or undetermined permission is visible, never silent; the two S5
gaps (nested placement, click relaunch) are closed before delivery is accepted.
**Non-Goals:** suppression and candidate logic (C10); actions or replies on notifications; waking a
sleeping Mac.

## Decisions

### D1. Option (d), notifier helper, as the only poster
- **Chosen: (d)** (S5 "Verdict": both options pass; recommendation (d)). Measured advantages over (b):
  fastest (direct exec warm, medians: 77–127 ms to `added`, 149–194 ms to `usernoted`; real Tauri
  shell hidden: 396 / 463 ms), no Dock tile (the regular-policy shell shows one for ~0.6–0.9 s), no
  "launched only to post" path in the shell, no `open` argument loss on a running app.
- **Only poster, also while the shell is open** (S5 recommendation 2): one permission row (if the main
  app also posted, a second row appears, S5 table "First permission"), one code path, one identifier
  space. Suppression therefore moves from the shell to the core (C10), using the shell's `presence`.
- **Nested placement: passed** (2026-12-13 20:04, product bundle).
  On 2026-12-12
  `VITE_NOTIFIER_ONBOARDING=1 bash apps/notifier/bundle.sh` placed `dev.talktalk.shell.notifier`
  at `Contents/Helpers/Notifier.app` in the product bundle. The staged and bundled executables
  compared byte-for-byte equal. `codesign --verify --strict --deep` exited 0 and the nested
  signature reported `Signature=adhoc`. The first `status` returned `not_determined` (exit 0)
  and `post` exited 4 before authorization. Neither result demonstrates a signing restriction.
  The refreshed onboarding build includes the 4.1 path check. On the same bundle,
  `bash apps/notifier/owner-check.sh --status` verified both ad hoc signatures, identifiers,
  display name, agent flag and icon file. It returned `not_determined` in the command sandbox
  and `authorized` outside it. Neither observation proves a first-use prompt or a displayed
  banner.
  S5b used its own identifier and a placeholder icon. For the product run, check the banner icon
  against the shell icon and the name 躬行 in the Notification Center group header if the banner
  omits it (`spikes/s5-closed-shell-notify/s5b/REPORT.md`, owner attribution check).
- Alternatives rejected: (b) as primary (slower, Dock tile, extra startup mode; kept as fallback, D7);
  `osascript display notification` (attributed to Script Editor); third-party notifier binaries (SEC
  S3/N5); a resident accessory process (P6).

#### Desktop banner investigation (macOS 26, 2026-12-13)

**Resolution at 20:04.** The owner identified the cause as the previous per-app alert
configuration. It had not been set to Desktop with Temporary alerts. The owner's screenshot
now shows Allow Notifications on for 躬行, Desktop, Notification Center and Lock Screen selected,
and Temporary as the alert style. With the shell closed, the lead ran
`bash apps/notifier/owner-check.sh --banner` on the same signed bundle. It printed
`status=authorized` and `Request accepted`. The lead's capture 1.5 seconds later shows the
top-right banner with the dark product tile, title **躬行 · 通知验证** and body
**通知测试已完成，等待你确认。** No code, signature or identifier change was needed.
This verifies 1.1. Click relaunch, the first prompt and repeated visual attribution remain separate.

**Attribution and delivery limits.** Under the owner's 2026-12-12 ad hoc signing decision,
the banner name and icon are bound only to the bundle ID `dev.talktalk.shell.notifier`.
The displayed identity cannot authenticate a publisher or distinguish copies in different
worktrees. The deep signature check in D3 verifies the integrity of the local bundle.

Task 5.1 measured a terminal-launched Bun process running `acceptance.ts`. The harness
supplied the expected core executable path to the poster and invoked the signed helper
with an explicit empty environment (`env: {}`). The current bundle contains no
`Contents/MacOS/talktalk-core`. Delivery from the product launchd agent remains unverified.
The earlier S5 LaunchAgent experiment used a spike build.

On 2026-12-14, after the staging change in 7.1, two runs of
`bash apps/notifier/owner-check.sh --status` outside the sandbox verified both ad hoc
signatures and IDs but returned `status=not_determined`. The lead confirmed that a stale
LaunchServices registration caused this reading. Repairing the registration restored
`status=authorized` on the same build (D6). The 2026-12-13 delivery measurements apply
to the earlier build.

**Earlier observation.** The owner delegated the GUI checks to the lead. With the shell closed,
`bash apps/notifier/owner-check.sh --status` verified the deep seal, both ad hoc signatures,
`dev.talktalk.shell` and `dev.talktalk.shell.notifier`. The helper reported `authorized`.
No first-use prompt appeared. Three `--banner` calls returned “Request accepted”. Screenshots
at one-second intervals for five seconds after posting captured zero banners. The owner
confirmed all three notifications in Notification Center. This establishes delivery with the
nested ad hoc helper. That initial run alone could not establish desktop presentation or click behavior. There is no evidence here for requiring a certificate or switching to D7.

**What controls presentation.**

- The sender is the helper. In `apps/notifier/Info.plist`,
  [LSUIElement](https://developer.apple.com/documentation/bundleresources/information-property-list/lsuielement)
  makes it a background agent without a Dock icon. The plist omits `NSUserNotificationAlertStyle`.
  [Apple's archived key reference](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/CocoaKeys.html)
  gives `banner` as the default for that key. It gives no guarantee about a newly registered
  helper's effective Desktop selection on macOS 26. Adding the default cannot override a
  [user-selected alert style](https://developer.apple.com/documentation/usernotifications/unnotificationsettings/alertstyle).
- `apps/notifier/src/main.rs` requests access only while undetermined. In
  `apps/notifier/src/native.rs`, `request()` asks for alerts and `status()` reads only
  `authorizationStatus`. [Authorization](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications)
  was already granted, so this run cannot verify the first prompt. Apple exposes
  `alertSetting`, `alertStyle` and `notificationCenterSetting` separately in
  [UNNotificationSettings](https://developer.apple.com/documentation/usernotifications/unnotificationsettings).
  A read-only XML conversion of `~/Library/Preferences/com.apple.ncprefs.plist` found zero
  `dev.talktalk` matches, including both IDs. That file cannot determine the effective settings
  in this case. Leave it untouched.
- `add()` sets title and body and schedules immediately. It leaves `interruptionLevel` at
  [active](https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel/active),
  which respects system controls. Escalating routine posts to time-sensitive or critical
  would change their meaning. The helper only installs a delegate on the no-argument click
  launch. [willPresent](https://developer.apple.com/documentation/usernotifications/unusernotificationcenterdelegate/usernotificationcenter%28_%3Awillpresent%3Awithcompletionhandler%3A%29)
  governs the foreground sender. For a background post macOS handles presentation. Adding
  a foreground callback to the click path cannot force a desktop banner.

**Troubleshooting if the symptom returns.** Record the existing settings before changing anything.

1. In [Notification Center](https://support.apple.com/en-gb/guide/mac-help/mchl2fb1258f/mac)
   expand one delivered 躬行 group and choose More → Notification Settings. This identifies
   the actual sender even if the shell and helper share a name. Alternatively use System
   Settings → Notifications → 躬行. Check Allow Notifications and select **Desktop** in
   Alert Style. Notification Center is a separate destination. Use Temporary for a banner
   or Persistent for a diagnostic that stays visible. Check that the sender is unmuted.
2. Test locally with the screen unlocked, Notification Center closed, [Focus](https://support.apple.com/en-euro/guide/mac-help/mchl613dc43f/mac)
   off and sharing or mirroring stopped. The [macOS 26 notification settings](https://support.apple.com/en-gb/guide/mac-help/mh40583/26/mac/26)
   can pause alerts during mirroring or sharing. If sharing is necessary, inspect Show
   Notifications → When mirroring or sharing the display. Allow Notifications there only
   if the owner wants notifications visible to viewers. Screenshots alone do not establish
   that sharing was active.
3. With the shell quit, run `bash apps/notifier/owner-check.sh --banner` once. Watch the
   desktop directly and record name, icon, settings and outcome before testing the click.
   Change one factor per repeat. If delivery remains center-only, the next code diagnostic
   is to read the three presentation fields above in the helper's existing settings
   callback, preserving the one-word stdout contract. Keep authorization and signing intact.

### D2. Helper app layout and language
- `Contents/Helpers/Notifier.app` or `Contents/Library/…` (task 1.1 picks the one that registers its
  own id), `CFBundleIdentifier = <bundle id>.notifier`, `LSUIElement = true`, display name and icon
  the product's (S5 gotcha 5: name and icon are fixed at the first LaunchServices registration, so
  they must be right in the first build that ships). Placed through `bundle.macOS.files`, signed
  inside-out: helper first, app last.
- Rust with `objc2-user-notifications` (S5: hand-written `objc2-user-notifications` worked first time
  in the Tauri shell stand-in), not Swift (ADR 0001). Built as workspace member `apps/notifier`.
- Exit-code contract (helper ↔ core, internal): `0` posted or status printed, `2` usage, `3` denied,
  `4` not determined, `1` any other failure. Alternative: print a JSON result line. Rejected: exit codes
  survive a crash between `add` and print, and S5 showed exiting right after `add` completion still
  delivers.

### D3. Core poster: direct exec, identity check, bound
- C10 builds item, shared-request and origin keys in `apps/core/src/attention/observer.ts`.
  Pass that opaque key unchanged, including any episode and CI suffixes.
- `apps/core/src/attention/closed-shell/` implements C10's `NotificationPoster`:
  `post({identifier, title, body}) -> posted | invalid_content | permission_denied | permission_not_determined |
  poster_unavailable | poster_timeout | failed`, and `status() -> NotificationPermission`.
- Unicode control (Cc) or format (Cf) characters in any post field return `invalid_content`
  before helper access. C10 records `failed` with status `exhausted` on that attempt, keeping
  the stored format compatible and the item visible without retrying the rejected text.
- Exec by absolute path derived from `process.execPath` (the core's executable inside `Contents/MacOS`),
  with `env` passed explicitly (LESSONS: pass `env` to `Bun.spawn`), no shell. System tools by absolute
  path (S5 gotcha 6). Identity check once per process: `/usr/bin/codesign -dv` on the helper must report
  the expected identifier and the app's team or signing identity. For the owner-approved ad hoc
  build, verify the enclosing app's deep seal, both identifiers and both ad hoc signatures.
  An ad hoc signature establishes no publisher identity. Reject symlinks and cache the verdict
  only for unchanged files. A mismatch returns `poster_unavailable`.
- Bound: 3,000 ms including identity verification, above S5's cold start (680–800 ms) and
  below C10's 5,000 ms worker timeout. On expiry kill the process and return `poster_timeout`.
- macOS may already have accepted the request when the helper times out. Killing the helper
  cannot withdraw that request. The poster never retries. C10's worker
  (`apps/core/src/attention/candidate.ts`) can retry a still-relevant candidate after backoff,
  up to three attempts in total. It reuses the event key as the request identifier. A successful
  re-post replaces the prior record, leaving one Notification Center entry for that key.
  Task 5.1 checked record replacement. Whether it displays a second banner was not measured.
- Alternative: `open -n -g -j` on the helper (S5: 239–267 ms to usernoted). Rejected: slower, and the
  core cannot read the helper's exit code through `open`.

### D4. Permission state
- Composition for C16: register `registerNotifierSettings` before opening the store. Construct
  one `NotificationPermissions` per core lifetime, await `start()`, pass it to C10 as both
  poster and permission source, and forward shell events to it. Pass `presence.isVisible`
  through a bound callback for C10 suppression. Call `stop()` on shutdown. C5 currently
  exposes first presence and disconnect, so first presence also registers a new connection.
  C16 can call `connected` earlier at authenticated shell attach. The monotonic 10-second
  limit coalesces events into a trailing check so a grant during onboarding is observed.
- There is no daemon settings table in this checkout. The `settings` topic's
  `notifier.settings` record (id `settings`) holds the permission field transactionally.
  Use `projectSettings` with the daemon's remaining settings to form the C0 wire row.
- `notificationPermission` in the `settings` row (protocol), written by the core only: from every post
  result (`3` → `denied`, `4` → `not_determined`, `0` → keep `authorized`/`provisional`) and from
  `notifier status` at core start, on each new shell connection, and on each `presence` change to
  focused, rate-limited to one run per fixed interval. C10 renders the denied banner from it and
  re-posts pending candidates when it becomes `authorized` or `provisional`.
- Why not trust only post results: a denied state would be learned only when something needs the
  owner; the banner should show before that (S5 recommendation 6).

### D5. Permission request from the shell
- `apps/shell/src-tauri/src/notifier/` exposes the Tauri command `notifier_request`, which resolves the
  nested helper relative to the shell's own bundle, runs `request` asynchronously and returns the state
  word. C10's onboarding step calls it through an injected port. The first prompt blocks
  `requestAuthorization` until answered (S5 observed 23 s to 8 min 40 s), so only the onboarding step
  waits on it; the core never calls `request`.
- Registration is one line in `main.rs` (C4-owned, declared exception), like C6's `daemon::register`.
- The owner approved bringing the minimum request path forward for task 1.1 on 2026-12-12.
  Set `VITE_NOTIFIER_ONBOARDING=1` for the first signed build to mount C10's onboarding step
  before C16 composition. This check leaves the owner channel disconnected. Only the foreground
  main webview's button invokes the command. No build script calls `request`.

### D6. Click handling
- **Confirmed cause of the permission reading (F, 2026-12-14).** The build contained
  only the nested helper. Before repair, `lsregister -dump` showed exactly one path for
  `dev.talktalk.shell.notifier`, the deleted staging copy at `target/notifier/Notifier.app`.
  `bash apps/notifier/owner-check.sh --status` printed `status=not_determined`.
- With owner approval, the lead ran `lsregister -u` on that stale path and `lsregister -f`
  on `target/release/bundle/macos/talktalk.app/Contents/Helpers/Notifier.app`. The same
  status check then printed `status=authorized`. The filtered dump listed exactly one
  path for the helper ID, the nested helper. This confirms the stale registration caused
  the incorrect status on this installation. Banner click relaunch remains unverified.
- **Recurrence and fresh installs.** A rebuild that recreates a standalone `Notifier.app`
  or moves the bundle can leave a stale record again. Does a fresh install register the
  nested helper without manual intervention? This remains open for 1.2 and C16 6.1.
  Capture the filtered result before any repair in the [1.2 checklist](README.md#12--click-to-relaunch).
- The helper registers its delegate on a no-argument LaunchServices launch, handles only
  the default notification action, and derives the enclosing bundle from the executable.
  A launch without a response expires after 10 seconds. The current absolute-path open
  passes no notification marker, so the shell cannot distinguish it from an ordinary open.
  The S5b custom scheme is absent from the product. Task 1.2 still needs the owner click
  and process check. A separate routing signal, if wanted, is the owner's P3 #45 decision.
- macOS relaunches the posting app (the helper) to deliver a click. The helper's delegate opens the main
  app by the absolute path of its enclosing bundle (`/usr/bin/open <App>.app`) and exits. Task 1.2
  verifies this on the product bundle (an S5 gap). Whether the shell can tell that its activation came
  from a notification (to select the needs-you queue and its oldest open item) is verified in the same task; if not, the app
  opens at its last view with the count visible, and the owner decides whether a deep-link mechanism is
  worth a follow-up.

### D7. Fallback (b), only if nested placement fails
- If task 1.1 fails, nothing else here is applied. The owner decides on a follow-up implementing S5's
  option (b): the core runs `/usr/bin/open -n -g -j <App>.app --args --notify-only` after checking the
  shell is not running (S5 gotcha 2), the shell posts and exits; ~0.4–0.5 s per post and a Dock tile
  while it runs (S5 measurements). The protocol keeps `hello{kind: notifier, mode: notify-only}` only
  for this path.

### D8. No state in the helper, no secrets in its inputs
- The helper receives only code-composed text on argv. It reads no DB, no control directory, no
  credential store, and has no token.

## Interfaces consumed

| From | Needs |
|---|---|
| C10 | `NotificationPoster` port and result enum; notification worker (claim, suppression, attempt bound); onboarding port for `notifier_request`; denied banner reading `notificationPermission`; notification key as identifier |
| C0 | `settings.notificationPermission` field and its values; `presence` frame (as the trigger for a status check); notification key format |
| C5 | Connected-shell events (new connection) for the status check |
| C4 | `tauri.conf.json` `bundle.macOS.files` entry and one `main.rs` registration line (declared exceptions) |
| C16 | Registers the module in `apps/core/src/modules.ts` |
| S5 | Measurements and gotchas cited above |

## Risks / Trade-offs

- [Nested helper does not register its own id] → task 1.1 first; fallback (b) by owner decision.
- [Click does not relaunch the nested helper] → task 1.2; without it a click does nothing useful; the
  count remains the fallback and the owner decides.
- [Name and icon fixed at first registration] → set before the first distributed build; never change
  the helper id after release (S5 recommendation 7).
- [Focus modes and DND suppress banners] → undetectable; the count and the badge remain.
- [The core cannot tell whether macOS displayed a banner] → `posted` means "added successfully";
  display is observed only in the manual acceptance run.
- [Authorization across rebuilds] S5 observed a denial after an ad hoc rebuild. The owner
  chose ad hoc signing for this run on 2026-12-12. If macOS requires a stable identity for
  authorization or delivery, stop at that step and record the observed failure. Do not switch
  signing identities or bundle identifiers to obtain permission.

## Apply decisions

1. P2 #33, approved by the owner on 2026-12-12. Only the single-module native library
   (`apps/notifier/src/native.rs`) may use unsafe Rust. Its Clippy policy requires documented
   unsafe blocks. The binary forbids unsafe code and the root workspace policy is unchanged.
2. Overview §11.2 records the shared-file exceptions. The owner also approved extending the
   Tauri pre-build command on 2026-12-12. A clean build otherwise fails while copying the
   missing helper. The existing frontend build runs first. Then `apps/notifier/bundle.sh --stage`
   builds and signs the helper. Run `bash apps/notifier/bundle.sh` from the repo root to build,
   sign the outer app last, verify both layers, and print the authorization state. This uses
   `codesign -s -` on both bundles and requires no signing certificate or keychain changes.
   The unsigned CI build uses ad hoc signing for the nested executable only.

C15 owns native notification activation; C16 verifies queue routing, oldest-item selection and
no answer/resolution in the assembled shell. This requirement moved from C10 at cross-review
because C10 cannot observe helper relaunch or route the application. C15 task 1.2 retains the
built-bundle manual check; C16 task 8.1 retains the automated composed acceptance.
