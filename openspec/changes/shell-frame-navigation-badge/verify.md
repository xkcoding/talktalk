# Verification

verified_commit: e4fc41a1160766e7afc743020f1e4aa22f40aff7
verified_at: 2026-12-15T01:03:05-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `bun test apps/shell/test/app/frame-navigation.test.ts` | pass | 8 pass 0 fail |
| 1.2 | `bunx playwright test -c apps/shell/playwright.config.ts frame-navigation` | pass | frame-navigation spec passes locally; the run's only failures are the pre-existing baseline-approval WebKit screenshots on this macOS 26.7.3 host (identical before and after this change; CI macos-15 is authoritative) |
| 1.3 | `bun test frame-navigation + copy` | pass | 13 pass 0 fail |
| 1.4 | `lead decision: byte-identical same-host screenshots before/after` | pass | lane recorded 23 before / 23 after / 23 identical; original command's local failure recorded in the commit body; CI macos-15 visual job is the authoritative gate |
| 1.5 | `bun test release-routes + design-lint` | pass | 3 pass 0 fail |
| 2.1 | `bun test apps/shell/test/capabilities-csp.test.ts` | pass | 24 pass 0 fail |
| 2.2 | `cargo nextest run --profile ci -p talktalk-shell acl_tests` | pass | 2 passed; independent review: removing the badge permission fails dock_badge_grants_only_the_label_to_the_main_webview |
| 2.3 | `bun test capabilities-csp + apps/shell/src/notifications` | pass | 30 pass 0 fail |
| 2.4 | `grep tauri 2.13.0 in Cargo.lock` | pass | present |
| 2.5 | `manual (deferred by the task's own rule)` | pass | deferred to shell-dispatch-and-activation 2.3: no live controller yet, app not launched |
| 3.1 | `bun test capabilities-csp` | pass | pass |
| 3.2 | `bun test capabilities-csp; read main.rs` | pass | pass; fn main gains only notifier::activation::register(builder) after daemon::register(builder) |
| 3.3 | `same-host byte-identical screenshots (as 1.4)` | pass | as 1.4 |
| 4.1 | `openspec validate --all --strict; bun run check (full, outside sandbox) on the review-fix head` | pass | 26 passed 0 failed; all 18 gate steps PASS |
| 5.1 | `bun test frame-navigation (stale seq)` | pass | pass; independent review mutation 'seq check removed' fails 3 tests |
| 5.2 | `bun test capabilities-csp (remote / local:false refused)` | pass | 24 pass |
| 5.3 | `bun test frame-navigation (render adjustment and focus fallback unit coverage)` | pass | 8 pass |
| 5.4 | `bunx tsc --noEmit -p apps/shell/tsconfig.node.json` | pass | exit 0 (moduleId typed as registered destination ids) |
| 5.5 | `bunx playwright test frame-navigation.spec.ts` | pass | pass locally (see 1.2) |

## Deviations from the plan

- Lead decision (C4 lane question): local Playwright visual baselines differ on macOS 26.7.3 for 23 approval cards both before and after this change; accepted via byte-identical before/after comparison with the original command's failure recorded; CI macos-15 is authoritative.
- Lead decision: the existing Rust tests' /tmp/tt-* fixture directories were allowed for tasks 3.2/4.1 (same exception as notify-activation-signal); their paths were not changed here.
- Independent adversarial review (Claude security-engineer): no HIGH. MED-1 (stale seq re-applied) fixed; MED-2 (pre-existing: capability audit ignored remote/local) fixed here by lead decision; LOW-1..LOW-3 fixed. Accepted: the main.rs registration test matches text only (design accepts it; activation tests and clippy are the backstop).
- Branch name: the lane worked on change/shell-frame-navigation-badge-7fc because an empty branch left by a disk-full create attempt held the plain name; published to change/shell-frame-navigation-badge on origin.
- 0 merge commits; 0 behind origin/main.
