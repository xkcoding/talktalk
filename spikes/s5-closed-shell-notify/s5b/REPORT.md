# Spike S5b report: nested notifier and banner click (C15 tasks 1.1 / 1.2)

- **Date:** 2026-12-10 · macOS 26.7.3 arm64 · Tauri 2.12.7 · Swift 6.4 · Bun 1.4.4
- **Check 1 (nested placement): PASS.** **Check 2 (banner click): PASS** — owner run 2026-12-10T04:47:39,
  `evidence/owner-20261210T044739/`, 0 failures.

## Built (under this directory)

- `app/`: minimal Tauri 2 app with custom scheme `talktalk-s5b://`; logs argv and every opened URL
  (`RunEvent::Opened`) to `/tmp/s5b-main-events.log`.
- `notifier/main.swift`: `LSUIElement` helper, modes `status`, `request`, `post`, `open-main`, and no-argument
  `listen` (what LaunchServices starts on a banner click: sets the delegate, waits ≤ 10 s for `didReceive`,
  opens the enclosing main app at the deep link). Reads authorization before `add`; exit codes 3 = denied,
  5 = not determined (never prompts), 6 = no response. Stdout = state word; JSON events to stderr and a log.
- `core-sim/main.ts`: compiled Bun stand-in; execs the helper by absolute path with an explicit environment.
- `scripts/build.sh` (S3 recipe: sign helper first, place via `bundle.macOS.files`, `tauri build --no-sign`,
  sign outer app last without `--deep`), `scripts/auto-check.sh`, `scripts/owner-run.sh`.
- Signing: self-signed identity from S3's `signing-identity.sh` in a temporary keychain.

## Check 1 — nested placement: PASS (`evidence/auto-auto2.txt`, 0 failures; main app not running)

| Check | `Contents/Helpers` | `Contents/Library/LoginItems` |
|---|---|---|
| `bundle.macOS.files` placed the signed helper bundle | PASS | PASS |
| `codesign --verify --strict --deep` on the outer app | exit 0 | exit 0 |
| Helper `Identifier=<main>.notifier`, `flags=runtime` | PASS | PASS |
| LaunchServices record at the nested path | PASS | PASS |
| Direct-exec `post` from the Bun stand-in | exit 0, 159 ms | exit 0, 151 ms |
| usernoted `Delivering <NotificationRecord app:"<main>.notifier">` | PASS | PASS |
| No helper process after the post | PASS | PASS |

- `Contents/Helpers` is enough; no fallback to option (b).
- LaunchServices registers the helper on its first run, not at build time.
- Automatic runs used provisional authorization (no prompt); attribution from usernoted logs.

```
codesign --verify --strict --deep: valid on disk / satisfies its Designated Requirement
Identifier=dev.talktalk.spike.s5b.auto2h.notifier flags=0x10000(runtime)
Delivering <NotificationRecord app:"dev.talktalk.spike.s5b.auto2h.notifier" ... req:"auto2h-1">
```

## Check 2 — banner click

Proven automatically (both placements): `open -g -j -b <helper id>` launches the nested helper by id (what a
click does) and it exits 6 after 10 s without a response; `open-main --url talktalk-s5b://attention/<id>` starts
the closed main app and delivers the URL via `RunEvent::Opened`; the same call reaches an already-running main
app (same pid, no second instance). **Unproven until a real click:** usernoted relaunching the exited helper and
`didReceive` firing.

## Findings

1. Deep link via a custom URL scheme + `RunEvent::Opened`, not argv (`open` drops `--args` on a running app).
   The shell can tell a notification activation from `talktalk://attention/<id>`.
2. The first `requestAuthorization` for a fresh id can fail instantly ("Notifications are not allowed…", no
   prompt, status stays `notDetermined`) — 2 of 4 fresh ids; the second attempt worked. C15 onboarding must not
   show "denied" on the first error: re-read status and retry once.
3. `bundle.macOS.files` accepts a directory source; Tauri did not re-sign the helper.

Not tested: notarized/Team ID build, Focus modes, `tauri-plugin-deep-link`.

## Owner run

Screen unlocked, Focus/Do Not Disturb off: `spikes/s5-closed-shell-notify/s5b/scripts/owner-run.sh`
(first build ~2 min; ids `dev.talktalk.spike.s5b` and `.notifier`).

1. Prompt for "S5b Notifier" (top right): **Allow**.
2. Banner "S5b click test A" (main app closed, helper exited): **click it** (or its Notification Center entry).
   Expected: the "TalkTalk S5b main app" window opens.
3. Banner "S5b click test B" (main app open): **click it**. Expected: no second instance.

Each wait is 150 s. Results go to `evidence/owner-<timestamp>/`. Report whether the banner showed the name
"S5b Notifier" and the icon (manual part of task 1.1). If "no didReceive", re-run once and click faster.

## Owner run result (2026-12-10T04:47:39, 0 failures)

- Permission already authorized for `dev.talktalk.spike.s5b.notifier` (granted in the first run, which aborted on
  a script bug fixed in `owner-run.sh`: `A || B && C` parsed as `(A || B) && C`).
- **A (main app closed, helper exited):** post 128 ms, delivered attributed to the notifier; the click relaunched
  the helper, `didReceive` fired, the main app started and received `talktalk-s5b://attention/owner-A-…`
  (459 ms from `didReceive`); no helper process left.
- **B (main app running):** post 128 ms; the click relaunched the helper, `didReceive` fired, the deep link reached
  the already-running main app (115 ms, no second process start); no helper process left.

## Attribution check by the owner (2026-12-10)

- **System Settings → Notifications:** "S5b Notifier" is listed with its name and our icon (the S3 placeholder,
  a plain blue square) → the nested helper's identity and icon are registered correctly.
- **Banner:** shows title + body only. macOS banners do not print the app name (it appears in the Notification
  Center group header and in Settings). The owner did not notice an icon on the banner; with the placeholder art
  this is inconclusive. **C15 must re-check with the real 躬行 icon** (task 1.1 manual item), and if the banner still
  shows no icon, investigate `CFBundleIconName` + asset catalog for macOS 26.
- A third owner run (20261210T045749) failed only "helper still running after post": a harness race (the posting
  process exited 13 ms after `add`; the fast click had already relaunched the helper in listen mode). Fixed:
  the check now matches only the posting process.

## Mapping to C15

Task 1.1: PASS for `Contents/Helpers`; name and icon registered (Settings); banner icon to re-check with the real icon.
Task 1.2: PASS — banner click relaunches the exited helper and opens the main app at the deep link, closed or running.

## Cleanup state

No LaunchAgents; no spike processes; temporary keychains deleted, search list = login keychain; `build/`,
`app/target/`, `app/gen/`, `/tmp/s5b-*` removed and gitignored. Ids used (do not reuse):
`dev.talktalk.spike.s5b.{autoh,autol,autoh2,autoh3,auto1h,auto1l,auto2h,auto2l,dry1}` and their `.notifier`
ids (provisional permission rows remain). Owner ids unused until the owner run.
