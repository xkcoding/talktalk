# Design: notify-when-shell-closed (C15)

Sources: `docs/architecture/overview.md` §2.11 (shell closed, OD8), §11.1 (S5 row: pass criteria),
§11.2 (C15 row), §12.5 R-A3; `design/system/states.md` §3 (one notification per event, no secrets);
ADR 0001 §4 (core as LaunchAgent; Rust and TypeScript only) and R3; `spikes/s3-core-packaging/REPORT.md`
(signing notes: `bundle.macOS.files` are copied, not re-signed, so they are signed first);
`spikes/s2-webview-motion/REPORT.md` (cold start 1.8 s unoptimized, idle footprint 178 MiB, via ADR 0001
§2); Tauri documentation via Context7 `/tauri-apps/tauri`
(`App::set_activation_policy(ActivationPolicy::Accessory)` and `set_dock_visibility(false)`, macOS) and
`/tauri-apps/tauri-docs` (notification plugin Actions API is mobile-only). Spec:
`specs/closed-shell-notifications/spec.md`. S5 has not run; nothing about the paths' behaviour is
verified yet. Statements below about macOS behaviour are hypotheses for S5 to confirm.

## Context

- C10 owns candidates (`pending`, `claimed`, `posted`, `suppressed`, `expired`), the claim command with a
  lease, content composition and the open-shell poster.
- The core is a LaunchAgent started from `<App>.app/Contents/MacOS/talktalk-core`; it can derive the app
  bundle from its own executable path. Its process runs in the owner's GUI session (a per-user
  LaunchAgent), but it is not the application that macOS attributes notifications to.
- Candidate paths (overview OD8): (b) the core launches the shell hidden with `open -g -j` and the
  shell posts; (d) a tiny notifier helper app inside the bundle posts as the app.

## Goals / Non-Goals

**Goals:** a closed shell does not mean a missed notification; the two paths are specified well enough
that S5 can pass or fail them against the same criteria; the chosen path plugs into C10's claim.
**Non-Goals:** choosing the path; actions or replies on notifications; waking a sleeping Mac.

## Decisions

### D1. Path choice is recorded here after S5
- **Chosen path: (not yet decided; filled in by apply task 1.1 from the S5 report).**
- Criteria (overview §11.1 S5): app-attributed notification, no focus change, no extra prompt after the
  first approval. Measurements to compare: attribution, permission prompts, focus stealing, latency.
- Tie-break if both pass: (b), because it ships no extra binary and shares the shell's permission and
  identity (P6), unless S5 shows a measured difference in attribution, prompts or focus favouring (d).
- If neither passes: do not apply this change; the owner is told that a closed shell means the
  notification waits (risk R-A3 stays open) and S5's findings are the input to a new proposal.
- Alternatives outside the two: `osascript -e 'display notification'` (attributed to Script Editor, not
  the app); `terminal-notifier` style third-party binaries (third-party code, SEC S3/N5); a persistent
  tray or accessory shell process (resident 178 MiB WebView, contradicts P6).

### D2. The core-side notifier is a poster like any other
- Directory `apps/core/src/attention/closed-shell/**` (needs an ownership grant; open question 1).
  It watches `pending` candidates, checks the connected-client registry from C5 for a client of kind
  `shell`, waits the grace period on the injected Clock, then calls C10's `notification.claim` with
  poster `closed-shell`, invokes the path through the `ClosedShellNotifier` port, and calls
  `notification.report`.
- Alternative: let each path claim for itself. Rejected: path (d)'s helper must not hold an owner
  capability, and path (b)'s shell in notify-only mode should only need claim and report; one core-side
  claimant keeps the rule "claim before post" in one place and testable without macOS.
- Grace period: a fixed constant (default 2 s) so a shell that is about to connect wins; recorded in the
  acceptance report. Attempts per candidate: at most 3 (backoff by the injected Scheduler).

### D3. One identifier per event
- The notification identifier is the candidate key `(entity, id, state, since)` hashed. Re-posting the
  same identifier replaces the banner on macOS if the posting API supports identifiers
  (`UNNotificationRequest.identifier` does; the Tauri plugin's JS surface does not document one),
  which is why path (b) or (d) must use an API that does, or accept a duplicate window only on a crash
  between post and report. S5 records which API each path used.

### D4. Path (b): notify-only shell
- `/usr/bin/open -g -j <App>.app --args --notify-only` by absolute path; the bundle path is derived from
  the core's executable and its `CFBundleIdentifier` is checked against the core's own before running.
- In `--notify-only` the shell does not create the main window, sets `ActivationPolicy::Accessory` and
  hides its Dock presence (Tauri macOS API cited above), connects with `hello{client: "shell",
  mode: "notify-only"}`, may send only `notification.claim` and `notification.report`, posts, and exits
  when there is no pending claim. If the owner activates the app (a click on a notification), it
  switches to normal mode: policy `Regular`, window shown.
- Why `open` rather than spawning the binary: LaunchServices gives the app its own identity and session;
  a child of the core would be attributed to the core's job.
- Cost: a cold start of the WebView app per post.

### D5. Path (d): helper app
- `Contents/Helpers/Notifier.app` (name per S5), `CFBundleIdentifier = <bundle-id>.notifier`, `LSUIElement`,
  signed with the app's identity before the app, placed through `bundle.macOS.files`; written in Rust
  (ADR 0001 fixes the languages; no Swift) using the UserNotifications framework through the `objc2`
  family already used for `SMAppService` in spike S3. Inputs on argv: identifier, title, body.
  Output: exit status mapped by the core to `posted`, `permission_denied`, or `failed`.
- The helper's notification permission is its own (per bundle identity): one first-use approval. Its
  notifications must show the app's name and icon: S5 checks that the helper's display name and icon can
  match the app's.
- Click handling: the posting application is relaunched by macOS to receive the click; the helper's
  handler runs `open` on the main app (absolute path derived from its own bundle location) and exits.
- Alternative: a XPC service or a login item. Rejected for v1: more moving parts than a run-and-exit
  helper.

### D6. No state in the poster, no secrets in its inputs
- Both paths receive only code-composed text. Neither reads the DB, the control directory, or any
  credential store; path (d) holds no token at all.

## Interfaces consumed

| From | Needs |
|---|---|
| C10 | Candidate rows and change topic; `notification.claim{key, poster}` / `notification.report{key, result, reason}`; content composer; `ClosedShellNotifier` port; permission-denied banner on shell start |
| C5 | Connected-client registry with client kind and mode from `hello`; owner socket `hello` field `mode` (notify-only) |
| C4 / C6 | Shell startup hook for argument parsing; bundle layout (helper placement for path d) |
| C0 | Candidate reasons: `permission_denied`, `poster_unavailable`, `poster_timeout`, `failed` |
| S5 | Report naming the path, the API used, measured latency and the prompt behaviour |

## Risks / Trade-offs

- [Hidden launch shows a window flash or steals focus] → S5 measures it; fails path (b) if it does.
- [Helper notification attributed to a different name or icon] → S5 measures it; fails path (d).
- [Focus modes and DND suppress banners] → undetectable; the count and the badge on next open remain.
- [Cold start latency of path (b)] → recorded per trial; compared with S5's p95 plus 50%.
- [Permission is per bundle identity, so path (d) asks once more] → one-time, expected, documented.
- [The core cannot tell whether macOS displayed a banner] → `posted` means "handed to the notification
  centre successfully"; display is observed only in the manual acceptance run.

## Open Questions

1. Ownership: `apps/core/src/attention/closed-shell/**` is a core path that overview §11.2 does not list
   for C15 (it lists shell or notifier paths). It sits next to C10's `attention/**`; proposed: C15 owns
   this subdirectory and C10 does not touch it. Lead to confirm. Registration of the notifier module
   goes through C16's `modules.ts`.
2. C5's `hello` needs a `client` kind and an optional `mode` field for notify-only shells; confirm C0
   includes them.
3. Whether the grace period and attempt bound should be owner-visible settings: proposed no (constants
   recorded in the acceptance report).
