# Spike S5 report: notifications with the shell closed (OD8 → C15)

- **Date:** 2026-12-10 · macOS 26.7.3 arm64 · Swift 6.4 (CLT) · Rust 1.91.1 · Tauri 2.12.7 · Bun 1.4.4
- **Verdict:** **PASS for both options.** Both post an app-attributed notification with no focus
  change and no extra prompt after the first approval. **Recommendation: (d) notifier helper app**,
  exec'd directly by the core, as the only poster. Fallback: (b) hidden Tauri shell.

## Built (hand-written, under this directory)

| Piece | What it is |
|---|---|
| `src/main.swift` | One Swift app whose role comes from Info.plist: `helper` = option (d) (`LSUIElement`, accessory); `shell` = stand-in for (b) (regular policy, no WebView). Modes `status`, `request`, `post` via `UNUserNotificationCenter` |
| `tauri-shell/` | Real Tauri 2 shell with a hidden window; posts via `objc2-user-notifications` (~60 lines) then exits — honest latency for (b) |
| `core-sim/main.ts` | Compiled Bun stand-in for the core: `/usr/bin/open -n -g -j <app> --args post …` or direct exec of the helper |
| `scripts/` | `build.sh`, `build-tauri.sh` (ad hoc / self-signed via S3's `signing-identity.sh`), `fire.sh`, `latency.py`, `mon.sh`, `agent-run.sh` (classic LaunchAgent), `owner-run.sh` (syntax-checked only) |
| `src/mon.swift`, `src/winmon.swift` | Focus and window monitors |

Bundle ids: `dev.talktalk.spike.s5.{h1,h2,b1,b2,d1,d2,p1..p4,t1}` — never reuse.

## Verdict per option

| | (b) core launches the shell hidden | (d) notifier helper in the bundle |
|---|---|---|
| Attribution | PASS (usernoted / NotificationCenter logs: shell id and name; banner presented) | PASS, attributed to the helper's id and name |
| First permission | One prompt for the shell id, even with `-g -j` | One prompt for the helper id (a second row appears if the main app also posts) |
| After rebuild | Survives (ad hoc b1→b2; provisional p3/p4) | Survives (self-signed h2; ad hoc h1 stayed denied; provisional p1/p2) |
| Focus | No change with `open -g` / `-g -j`; plain `open` steals focus | No change |
| Dock | Regular-policy app shows a Dock tile while running (stand-in 0.2–0.5 s, Tauri ~0.6–0.9 s, polled); no window | None |
| Latency | ~2× slower | Fastest |
| Moving parts | Needs a "launched only to post" path; `open` on a running app drops `--args` (`-n` works) | A second signed app in the bundle; click handling to solve |

## Measurements (medians of 5 warm runs, ms from launch request)

| Path | Auth | Signing | added | usernoted |
|---|---|---|---|---|
| (d) helper via `open -n -g -j` | provisional | ad hoc | 197 | 267 |
| (d) helper via `open -n -g -j` | provisional | self-signed | 170 | 239 |
| (d) helper via `open -n -g -j` | authorized | self-signed | 180 | 248 |
| (d) helper, direct exec | provisional | ad hoc | 77 | 149 |
| (d) helper, direct exec | authorized | self-signed | 127 | 194 |
| (b) Swift shell stand-in | provisional | ad hoc | 184 | 257 |
| (b) Swift shell stand-in | authorized | ad hoc | 169 | 235 |
| **(b) real Tauri shell, hidden** | provisional | ad hoc | **396** | **463** |
| From a LaunchAgent (Bun stand-in, 1 sample) | provisional | ad hoc | helper open 242 · helper exec 94 · Tauri 637 | — |

- Cold start after rebuild: 680–800 ms to `didFinishLaunching` (warm 100–150 ms).
- Exiting right after `add` completion still delivers.
- Same request identifier replaces the delivered notification; a new identifier adds one (fits C10 dedupe keys).
- **Denied:** `add()` returns no error and nothing is shown — read `authorizationStatus` first. Denial survives rebuilds (tested on the helper).
- First prompt (`com.apple.notificationcenter.askpermissions`) blocks `requestAuthorization` until answered (8 min 40 s / 23 s / 5 min 57 s observed). The helper never became active.
- `open -g -j` and direct exec both work from a classic LaunchAgent running the compiled Bun binary.

## Gotchas

1. `NSWorkspace.runningApplications` updates only while the run loop spins.
2. `open` on a running app drops `--args`: the core must check whether the shell is running first.
3. The first prompt can block for minutes: never wait on it from the background; request permission from the shell while the owner is present.
4. `add()` succeeds silently when denied: check authorization first.
5. App name/icon are fixed at the first LaunchServices registration.
6. Call `/usr/bin/open`, `/usr/bin/log`, `/usr/bin/codesign` by absolute path.
7. `UNUserNotificationCenter` needs a real bundle; ad hoc and self-signed with hardened runtime both work.
8. `tauri-plugin-notification` not tested; hand-written `objc2-user-notifications` worked first time.

## Recommendation for C15

1. `apps/notifier/`: `LSUIElement` app named and iconed like the product, id `<bundle id>.notifier`;
   `notifier post --id <dedupeKey> --title … --body …` reads settings, adds the request, exits; denied or
   not-determined → distinct exit code, posts nothing. ~0.1–0.2 s warm.
2. Route all notifications through the helper, also while the shell is open (one permission row). The
   shell reports focus/visibility to the core; the core applies states.md §3 suppression — this moves
   suppression from the shell to the core (touches overview §2.11).
3. First permission request from the shell during onboarding (`notifier request`).
4. Before C15: verify the helper nested in the bundle (`Contents/Library/…` or `Contents/Helpers`, signed
   inside-out, placed via `bundle.macOS.files`) registers its own id and posts; verify banner click relaunches
   the helper and it can open the main app.
5. If nested placement fails: fall back to (b) hidden Tauri shell (~0.4–0.5 s, Dock tile, notify-only path).
6. Either way, show an in-app banner for the denied state.
7. Permission is keyed by bundle id: never reuse S5 ids or change product ids after release.

## Gaps

Banner icon/text on screen (attribution from logs only); banner click/relaunch; denied state for (b);
self-signed shell prompt (b2); Tauri `ActivationPolicy::Accessory` for (b); login time, Focus modes, nested
helper, notarized/Team ID builds.

## Optional owner steps (not blocking)

`scripts/owner-run.sh` builds o1–o5 and requests permission one app at a time (prompts at top right):
Allow for "S5 O1 helper adhoc", "S5 O2 helper selfsigned", "S5 O3 shell adhoc", "S5 O4 shell selfsigned";
Don't Allow for "S5 O5 helper adhoc". It deletes its keychain on exit, not its builds.

## Cleanup state

No LaunchAgents left; throwaway keychains deleted, search list = login keychain only; builds and `/tmp`
files removed; no processes running. Leftover permission entries (not removable from CLI): b1 allowed,
h2 allowed, h1 denied, p1–p4 and t1 provisional. Notification Center may hold "S5 …" notifications.
