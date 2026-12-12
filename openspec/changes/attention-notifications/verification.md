# Cross-review verification evidence

Local verification on 2026-12-11, after the authorized local rebase onto PR #18 (`990ef98`).
Store and protocol source files remain unchanged. No push, merge, PR or archive was performed.

**Lead decision, 2026-12-11:** review #6 / task 5.6 is deferred as a known performance limitation.
Its checkbox remains unticked; the store will not be changed in C10. Other review corrections have
regressions and separate commits. Passing gates do not establish the missing bounded-read property.
C10 still exposes integration ports; this is not native notifier or assembled-shell acceptance.

## Findings and regressions

| Finding | Status | Red evidence quoted in commits / verified behavior |
| --- | --- | --- |
| #1 shared approvals | FIXED | Expected 1 candidate, received 2. One item/request key now produces one candidate/post in either write order and across separate mirror commits. U2 and journey assert actual counts. |
| #2 CI outcome events | FIXED | Expected 3 posts, received 1 for both outcome orders. Durable observations distinguish changed outcomes, including pending/unknown between green results; identical repeats retain the key. Superseded unposted events expire. |
| #3 permission restart | FIXED | Expected 1 post, received 0 after revision reset. Persisted source epochs scope revision comparisons to a source lifetime. |
| #4 presence | FIXED | Stale visibility expected false, received true; provisional suppression expected 1 post, received 0; failed-send retry retained focused=true. Presence expires after 30 seconds; shell refreshes every 10 seconds and retries at 1 second. Round-two N2 supersedes provisional suppression of already-seen candidates; see below. |
| #5 acceptance metrics | FIXED | Injected actual owner progress command expected count 1, received 0 from the handwritten list. Actual store calls, candidate snapshots, poster calls and first-notice coordinator event indices now drive the metrics. |
| #6 observer reads | DEFERRED | Unrelated transition expected 0 calls/rows, received 4 calls/80 rows; now 0/0. Relevant reads remain unbounded: 7 rows with one prior question, 202 with forty (8 read calls in both cases). |
| #7 posting predicate | FIXED | Stale green expected 0 posts, received 1. Registry predicates/outcomes are checked at claim and immediately before posting. Synchronous poster exceptions are recorded as failed attempts. |
| #8 equal timestamps | FIXED | Valid same-millisecond failed → queued → failed expected 2 posts, received 1 without the sequence. A durable per-origin record version distinguishes episodes and survives deletion. |
| #9 unavailable poster | FIXED | At two seconds expected 2 attempts, received 3. Exponential retry, exhausted state, needs-you delivery issues and explicit C15 availability recovery pass. |
| #10 notification activation | MOVED AS AUTHORIZED | C10 unexpectedly contained the click requirement. C15 owns native activation; C16 task 8.1 verifies oldest-item selection and no resolution. Their implementation tasks remain unchecked. |
| Title content | FIXED | Title contained agent prose 1000 after secret redaction. Both title/body are asserted over 100 fixtures; free-form title input uses a code-owned fallback. |

The initial same-millisecond fixture wrongly attempted the forbidden done → running transition.
Commit `87961eb` claimed green before its test completion was collected. Follow-up `88da928`
corrects that evidence: both valid transitions are asserted, sequence removal fails with 1 post
instead of 2, and restoring it passes. Earlier commits were not amended.

## Exact remaining interface gap

`ReadContext.get/record` support primary-key lookup; `list/records` return entire tables, with no
predicate, index or limit. The merged observer round must find shared-request peers in the current
transaction, including rows whose observer writes have not yet been applied. A committed-view cache
cannot supply them. C1 needs a bounded transactional lookup for those peers and indexed item/candidate
lookups (or equivalent round context plus indexed records). No store/protocol edits or private SQL
connections were introduced to bypass the public contract. The read diagnostic is explicitly not a
bounded-read acceptance test. Task 5.6 remains deferred and unticked. The follow-up is a separate
store change adding bounded/indexed transactional lookups, followed by C10 adopting those lookups
and asserting bounded reads against growing history.

Episode sequence deviation: observers cannot read the receipt/audit sequence before commit, so
C10 uses its own durable monotonic record version rather than the wall-clock `since` value.

## Acceptance measurements

The corpus is **27 synthetic fake-agent transcripts derived only from committed baseline aggregates**;
no private or historical transcript data was accessed. Each current/stale-before-answer/stale-before-send
schedule observes 27 same-commit contextual items, 27 candidates, 27 posts, zero duplicate
items/candidates/posts, zero stale answer deliveries and maximum measured events-to-notice 0.
Current answers deliver 27 times; both stale schedules deliver zero times. The journey captures
actual owner commands and includes an injected-progress-command negative control.

The wording catalogue retains the owner's **approved as-is, 2026-12-11** decision. The catalogue
file is unchanged; invalid/free-form display names now use a code-owned fallback.

## Round-one gate results

The full check exited 0 with all 18 gates passing, including design and all five Rust checks.
The final attention rerun exited 0: 860 pass, 0 fail, 59190 assertions across 16 files
(seed 2311763301). The fast gate exited 0, including ten reruns of 17 changed test files. The earlier repeated runs
exited 1 while additional regressions were being introduced (later approval mirror, then intervening
pending CI); final acceptance is taken only from runs after those fixes.

### Full check summary

| step            | status | time   | note
| --------------- | ------ | ------ | ----
| format          | PASS   | 1.8s   |
| lint            | PASS   | 4.2s   |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 1.5s   | 6 project(s)
| tests           | PASS   | 43.5s  |
| knip            | PASS   | 7.8s   | ratchet, baseline in scripts/ratchet
| ratchets        | PASS   | 2.9s   | suppressions, max file lines
| typos           | PASS   | 0.6s   |
| commit messages | PASS   | 0.2s   | 990ef98f6f0eb03a52f3dfdf2301491c391e2261..HEAD
| gitleaks        | PASS   | 2.2s   | gitleaks git, gitleaks dir
| boundaries      | PASS   | 4.5s   |
| openspec        | PASS   | 0.9s   |
| shell build     | PASS   | 1.8s   |
| core compile    | PASS   | 0.6s   |
| rust            | PASS   | 13.2s  | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear
| actionlint      | PASS   | 0.2s   |
| zizmor          | PASS   | 0.2s   |
| design:verify   | PASS   | 0.4s   |

### Final command exit codes

| Command | Exit | Evidence |
| --- | --- | --- |
| `bun install --cwd=design --frozen-lockfile` | 0 | 5 installs checked; no lockfile changes |
| `openspec validate --all --strict` | 0 | 18 passed, 0 failed |
| `bun run check` | 0 | All 18 gates pass; local test sockets permitted; design runs |
| `bun test apps/core/src/attention --rerun-each 10` | 0 | 860 pass, 0 fail, 59190 assertions |
| `bun run check:fast` | 0 | Affected package tests and changed tests ×10 pass |
| `committed --config committed.toml origin/main..HEAD` | 0 | Conventional Commit history validated |

Earlier development attention reruns exited 1 for the newly introduced mirror and pending-CI
regressions. They are superseded by the final frozen-code run above; no retries or quarantines
were added to the test runner.

### Fast check summary

| step                  | status | time   | note
| --------------------- | ------ | ------ | ----
| format                | PASS   | 0.3s   | 54 changed file(s)
| lint                  | PASS   | 1.3s   | 43 file(s)
| css-motion            | SKIP   | 0.0s   | no changed CSS
| typecheck             | PASS   | 1.0s   | 3 project(s)
| tests                 | PASS   | 31.4s  | @talktalk/core, @talktalk/shell
| tests --rerun-each 10 | PASS   | 64.7s  | 17 new/changed test file(s)

## Round-one scope status

At the close of round one, 31 of 32 tasks were ticked; the remaining task 5.6 is explicitly deferred by the lead decision
for the known performance limitation and follow-up recorded in design.md risks.
The owner-approved catalogue and synthetic aggregate-only corpus decisions remain in force.
C15/C16 activation tasks are explicitly pending in their own changes. Local commits only;
no push, merge, draft PR, archive or store/protocol source edits.

## Lead-decision documentation follow-up

Confirmed that C10's spec no longer claims notification-click implementation. C15's
`specs/closed-shell-notifications/spec.md` Click behavior owns activation, oldest-open-item selection
and no answer/resolution; C10/C15/C16 designs explain the move because C10 owns neither the native
helper activation path nor the assembled shell router. C15 task 1.2 and C16 task 8.1 retain acceptance.
This follow-up changes documentation only; the store, protocol and product implementation are unchanged.

Documentation follow-up checks: `openspec validate --all --strict` exited 0 (18/18),
`committed --config committed.toml origin/main..HEAD` exited 0, and the notification-click
scope test exited 0 (1 test, 4 assertions). The required `bun run check:fast` rerun exited 0:

| step                  | status | time   | note
| --------------------- | ------ | ------ | ----
| format                | PASS   | 3.2s   | 54 changed file(s)
| lint                  | PASS   | 8.0s   | 43 file(s)
| css-motion            | SKIP   | 0.0s   | no changed CSS
| typecheck             | PASS   | 6.4s   | 3 project(s)
| tests                 | PASS   | 47.2s  | @talktalk/core, @talktalk/shell
| tests --rerun-each 10 | PASS   | 73.8s  | 17 new/changed test file(s)

## Round-two regression evidence

- N1: 25 timer ticks advanced the candidate version from 2 to 27; final suppression now writes once.
- N2: seen-then-switch expected zero posts, received one; fresh visibility is now final, including
  worker restart. Presence already stale at the first core decision cannot suppress.
- N3: task-first answer returned `stale_origin`; external sending left the task item open.
  Explicit approval takeover now preserves the item/candidate keys. Both subject ids are the
  shell visibility contract because the presence protocol excludes attention-item entities.
- Phantom successor: domain decisions and expiry expected zero open items, received one. Tests
  use valid pending → sending → allowed_once/denied and pending → expired(timeout) transitions.
- N5: the original event-loop-wait regression failed (`expected false, received true`) but the
  deterministic single-barrier replacement in commit `0564839` also passed before the fix. That
  commit's claim about its negative control was incorrect. The follow-up adds a second serialized
  transaction barrier: restoring the pre-fix worker now exits 1 (`expected posted, received claimed`);
  the fixed candidate suite exits 0 (15 pass). No history was amended.

### N4: minimal cross-change activation artifacts

The round-one #10 move touched only the following C15/C16 artifacts; round two adds no edits to them:

- `openspec/changes/notify-when-shell-closed/design.md`: native activation ownership and C16 wiring.
- `openspec/changes/notify-when-shell-closed/tasks.md`: task 1.2 retains oldest-item activation acceptance.
- `openspec/changes/notify-when-shell-closed/specs/closed-shell-notifications/spec.md`: click opens the
  needs-you queue, selects the oldest open item, and does not answer or resolve it.
- `openspec/changes/slice1-closed-loop-e2e/design.md`: composed routing verification belongs to C16.
- `openspec/changes/slice1-closed-loop-e2e/tasks.md`: task 8.1 retains the integration acceptance.

C10's spec/design move the requirement because C10 owns neither native activation nor the assembled
shell router. Those C15/C16 implementation tasks remain pending; no draft PR is created here.

## Round-two gate results

After task 6.5's test typing and requirement-length corrections, `bun run check` exited 0:
all 18 gates passed, including `design:verify`. The earlier strict validation exited 1 for an
overlong requirement, and the first full check exited 1 for TS7053/TS2339 in new test fixtures;
these failures were corrected without skips, retries in the runner, or hook bypasses.

The explicit `bun test apps/core/src/attention apps/shell/src/notifications --rerun-each 10`
exited 0: 1070 pass, 0 fail, 60340 assertions across 19 files (seed 4107944998).
The final fast gate includes every one of these 19 files in its ten-repeat set, including the
subsequent test-fixture typing corrections. The frozen production implementation is unchanged.

### Full check summary

| step            | status | time   | note
| --------------- | ------ | ------ | ----
| format          | PASS   | 0.7s   |
| lint            | PASS   | 2.9s   |
| css-motion      | PASS   | 0.1s   |
| typecheck       | PASS   | 1.1s   | 6 project(s)
| tests           | PASS   | 39.1s  |
| knip            | PASS   | 4.4s   | ratchet, baseline in scripts/ratchet
| ratchets        | PASS   | 2.7s   | suppressions, max file lines
| typos           | PASS   | 0.3s   |
| commit messages | PASS   | 0.2s   | 990ef98f6f0eb03a52f3dfdf2301491c391e2261..HEAD
| gitleaks        | PASS   | 1.9s   | gitleaks git, gitleaks dir
| boundaries      | PASS   | 1.3s   |
| openspec        | PASS   | 0.9s   |
| shell build     | PASS   | 0.9s   |
| core compile    | PASS   | 0.8s   |
| rust            | PASS   | 6.8s   | cargo fmt --check, cargo clippy, cargo nextest, cargo deny, cargo shear
| actionlint      | PASS   | 0.2s   |
| zizmor          | PASS   | 0.3s   |
| design:verify   | PASS   | 0.3s   |

### Final fast check summary (exit 0)

| step                  | status | time   | note
| --------------------- | ------ | ------ | ----
| format                | PASS   | 0.6s   | 57 changed file(s)
| lint                  | PASS   | 2.4s   | 46 file(s)
| css-motion            | SKIP   | 0.0s   | no changed CSS
| typecheck             | PASS   | 1.7s   | 3 project(s)
| tests                 | PASS   | 38.9s  | @talktalk/core, @talktalk/shell
| tests --rerun-each 10 | PASS   | 70.9s  | 19 new/changed test file(s)

### Round-two final command exit codes

| Command | Exit | Evidence |
| --- | --- | --- |
| `bun install --cwd=design --frozen-lockfile` | 0 | 5 installs checked, no changes |
| `openspec validate --all --strict` | 0 | 18 passed, 0 failed |
| `bun run check` | 0 | All 18 gates pass, including design and Rust |
| `bun test apps/core/src/attention apps/shell/src/notifications --rerun-each 10` | 0 | 1070 pass, 0 fail; all 19 files also repeated by the final fast gate |
| `bun run check:fast` | 0 | Affected package tests and all 19 changed test files ×10 pass |
| `committed --config committed.toml origin/main..HEAD` | 0 | Conventional Commit history validated |

37 of 38 tasks are now ticked. Only task 5.6 remains unticked, explicitly deferred by the lead
with its measured cost and separate store follow-up in design risks. N1/N2/N3/N5 and the phantom
successor regressions are complete; N4's cross-change file list is above. Store/protocol source
files remain unchanged. No push, merge, PR, archive, amend or additional rebase was performed.
