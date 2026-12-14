# Verification

verified_commit: 780cd420c9dfff79da77d99d752056cd2b18086a
verified_at: 2026-12-14T07:09:11-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree, outside the lane sandbox)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1, 1.2, 1.4 | `cargo nextest run --profile ci -p talktalk-notifier`; `cargo clippy --all-targets --locked -- -D warnings`; rg guard for `usr/bin/open\|userInfo\|.content()\|.notification()` in apps/notifier/src | pass | 6/6 tests pass; clippy clean; guard prints 0 lines. |
| 1.3 | `bun test apps/notifier/test/isolation.test.ts`; rg guard for `tt.sock\|owner.sock\|@talktalk/protocol` in apps/notifier | pass | Static isolation test passes; guard 0 lines. The `TT_REAL_SANDBOX=1` variant was run by the lane; the lead did not re-run it because it posts through the real helper to Notification Center. |
| 2.1, 2.2 | `bash apps/notifier/bundle.sh --check` | pass | exit 0 on the lane's built bundle (marker sealed in the helper bundle). The lead did not rebuild the bundle. |
| 3.1–3.5, 3.7 | `cargo nextest run --profile ci -p talktalk-shell notifier::`; clippy; rg guard for `crate::channel\|channel_command\|channel_connect` | pass | 12/12 `notifier::` tests pass (recognise, state machine, ACL, reload); guard 0 lines. |
| 3.6 | builder registration in main.rs | handed off | Owned by C4: `shell-frame-navigation-badge` tasks 3.1–3.2 add `notifier::activation::register(builder)` and its test. |
| 4.1 | manual: real click on a bundle with 3.6 and the shell ready handshake | handed off | Needs `shell-frame-navigation-badge` and `shell-dispatch-and-activation` task 3.2; folded into the owner's deferred C15 1.2 click check. |
| 5.1 | `openspec validate --all --strict`; `bun run check` (superset of check:fast) | pass | validate exit 0; `bun run check` exit 0 on this commit with all 18 steps PASS (format, lint, css-motion, typecheck, tests, knip, ratchets, typos, commit messages, gitleaks, boundaries, openspec, shell build, core compile, rust, actionlint, zizmor, design:verify). |

## Deviations from the plan

- 3.6 and 4.1 are handed off to the consumer changes above (lead decision, 2026-12-14); they depend on this change and cannot be satisfied inside it.
- Independent review (Claude security reviewer): nothing MED or above; each fix reverted in a /tmp copy made its test fail. L2 (fall back to opening the app when LaunchServices refuses the marker) and L4 (unique self-cleaning test fixture dir) were fixed red-first (51060cf6, 780cd420). Accepted LOW, recorded in design.md: a stale ready from a reloaded page can lose one click; path canonicalisation runs on the main thread for open-URL events; the marker path is computed once at startup.
- Tests that create short-path sockets under /tmp/tt-* (repo-managed fixtures) were allowed by the lead for 1.3 and 5.1.
- 0 merge commits; 0 behind origin/main; merge-tree reports no conflicts.
