# Verification

verified_commit: 029980685e0e83c82a63864811b7c8bebe922c31
verified_at: 2026-12-14T01:26:31-07:00
executor: codex-cli 0.177.3
approval_posture: auto-review
verified_by: orchestrator (re-ran every check below inside the lane worktree, outside the lane sandbox)

## Checks

| Task | Check | Result | Evidence |
|---|---|---|---|
| 1.1 | `codesign --verify --strict --deep talktalk.app`; `codesign -dv` on the nested helper; nested executable `status` | pass | codesign exit 0; Identifier=dev.talktalk.shell.notifier matched once; status printed `authorized` (after the owner-approved LaunchServices repair, see 7.1). |
| 1.2 | manual: banner click relaunch | deferred | Owner deferred 2026-12-14 ("not a core blocker"). Not run. Carried into C16 6.1 with the fresh-install registration question. |
| 2.1 | `cargo nextest run --profile ci -p talktalk-notifier` | pass | 4 passed, 0 skipped. |
| 2.2 | `TT_REAL_SANDBOX=1 bun test apps/notifier/test/isolation.test.ts`; `rg -n "tt.sock\|owner.sock\|@talktalk/protocol" apps/notifier` | pass | 2 pass, 0 fail; rg printed 0 lines. |
| 3.1, 3.2, 3.3, 7.2, 7.3, 7.7 | `bun test` poster, permission, identifier and candidate tests | pass | 37 pass, 0 fail across 4 files. Independent reviewer reverted each of B, C, G in a /tmp copy and the named tests failed. |
| 4.1 | `cargo nextest run --profile ci -p talktalk-shell notifier::` | pass | 2 passed. |
| 5.1 | `acceptance.ts --trials 20` (live, posts real banners) | pass (not re-run at final HEAD) | Lane's 2026-12-13 live run in the owner's GUI session: closed 20/20 banner events, warm median 132.5 ms; open-unfocused 20/20, 128.5 ms; zero focus changes, windows, prompts, duplicates or surviving helpers. Not re-run by the lead because it posts 82 banners on the owner's screen; later commits (A–G) touch bundling, input rejection and listener isolation, all covered by tests above and by 1.1/7.1 checks. |
| 5.2 | manual: attribution, onboarding approval, permission rows | deferred | Owner deferred 2026-12-14. Not run. |
| 5.3 | `acceptance.ts --failures` | pass | Four cases permission_denied, permission_not_determined, poster_unavailable, poster_timeout: retries 0, needsYou 1 each; timeout case killed and reaped (code 137). |
| 6.1 | `bun test packages/protocol/test/invariant-registry.test.ts` | pass | 1 pass. |
| 6.2 | `openspec validate --all --strict`; `bun run check` (superset of check:fast) | pass | Both exit 0 on this commit; all 18 check steps PASS (format, lint, css-motion, typecheck, tests 524 s, knip, ratchets, typos, commit messages, gitleaks, boundaries, openspec, shell build, core compile, rust, actionlint, zizmor, design:verify). |
| 7.1 | `bash apps/notifier/bundle.sh --check` | pass | exit 0. With owner approval the lead ran lsregister -u on the stale staging path and -f on the nested helper: status not_determined → authorized; dump lists only the nested path. |
| 7.4, 7.5 | `rg -U` on design.md | pass | 1 match each. |
| 7.6 | `bun test apps/notifier/test/registrations.test.ts`; `rg "lsregister.*-dump" README.md` | pass | 3 pass; 1 match. Reviewer confirmed the fixture holds only our own ids and placeholder paths. |
| openspec | `openspec validate notify-when-shell-closed --strict` | pass | valid. |

## Deviations from the plan

- Tasks 1.2 and 5.2 (owner manual checks) are deferred by the owner on 2026-12-14 and stay unticked.
- Independent review (Claude security reviewer, three rounds): A–G fixed red-first. Remaining LOW, accepted: the registration checker hard-codes the worktree build path, so it cannot check an installed copy until it takes the expected path as an argument (needed for C16 6.1); on a real machine it prints absolute home paths, which must be replaced by a placeholder before pasting into public evidence.
- Fresh-install registration of the nested helper is unverified; delivery from the product launchd agent is unverified (the current bundle has no talktalk-core). Both are recorded in design.md and carried into 1.2 and C16 6.1.
- 0 merge commits; 33 commits ahead of origin/main, 0 behind; merge-tree reports no conflicts.
