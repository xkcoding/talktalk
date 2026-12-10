# Current state and baseline (step 02)

- **Status:** Draft, awaiting owner confirmation (exit gate of step 02, `docs/process/stages.md`).
- **Written:** 2026-12-10. **Re-derived:** 2026-12-10 with `scripts/baseline/` (owner authorized read-only access to all git repositories and agent histories on 2026-12-10).
- **Evidence window:** `[2026-10-10T00:00Z, 2026-12-10T00:00Z)` (60 days, UTC) unless noted.
- **Serves:** `docs/product/vision.md` §1 (problem + evidence), §3 (target user), §5 (U1–U5).
- **Feeds:** step 05 (targets are set there, not here) and step 07 (evals measure the same quantities on real tasks, H2).

## 0. How to read this

**Sources.** Every fact cites one of these.

| ID | Source |
|---|---|
| B | `scripts/baseline/out/baseline.json`, field given as `B:field.path`. Produced by `bun scripts/baseline/mine.ts`; definitions in `scripts/baseline/DEFINITIONS.md` |
| O | The original 2026-12-09 mining: its three sub-agent reports and scripts, recovered read-only from the Claude Code session that ran it (the scripts had been deleted from `/tmp`) |
| V | `docs/product/vision.md` (§ given) |
| R | `docs/research/README.md` (section given) |
| L | `docs/agents/LESSONS.md` |
| P | `docs/process/stages.md` |
| S | `docs/security.md` |
| M-mowen, M-input | owner notes in the Claude project memory for this repo (read-only) |
| SK | Skill descriptions of `dispatch:codex`, `dispatch:omp`, `dispatch:agy`, `peer:peer` as listed to Claude Code on 2026-12-10 |
| G | This repo's git history and GitHub PR #1 |
| OA | Owner answers, 2026-12-10 (recorded in §9) |

**Baseline status markers.**
- **K** counted by `scripts/baseline` (field cited). Re-running the script on the same machine gives the same number.
- **H** counted by a heuristic in `scripts/baseline` (rule in DEFINITIONS.md); precision not hand-checked on every item.
- **TM** to measure — not in any local log; how to obtain it is stated.

**Excluded by rule.** Content of the Mowen Bot group feature test (2026-12-09) is not used as requirements or design input (V §7 D-006, M-input). The `dispatch:*` skills are described only as the **current workflow**, not as a design basis (D-006).

**Privacy.** The script output holds counts, dates and repository labels only. Repositories outside the owner's personal namespace are labelled `work-1` … `work-9`. Credential matches are counted, never stored. Ids for step-07 task selection are in `scripts/baseline/out/private/` (gitignored).

## 1. Whole-workflow numbers (60 days)

| Quantity | Value | Status | Source |
|---|---|---|---|
| Claude Code sessions with an owner message | 32 (34 by the original rule) | K | B:volume.claudeSessions.withOwnerMessage, .asOriginal |
| Owner messages in Claude Code | 2,195 (1,990 typed text, 205 slash commands) | K | B:volume.claudeUserMessages |
| Scheduled (not owner) messages in Claude Code | 637 | K | B:volume.claudeUserMessages.scheduled |
| Hand-written requests to other agents | 132 (Codex CLI 59, Codex Desktop 73 turns in 16 threads; omp/agy 0). Lower bound: the index lists 84 Desktop threads, 68 have no rollout left | K | B:volume.handwrittenRequestsToOtherAgents |
| Commits / repos touched | 2,027 / 14 (124 repositories discovered) | K | B:volume.commits, B:volume.reposDiscovered |
| OpenSpec changes | 134 (117 archived) in 8 repos | K | B:openspec.changes, .archived, .byRepo |
| OpenSpec tasks | 2,091; per change median 13 (P25 9, P75 20, max 51) | K | B:openspec.tasks |
| Dispatched OpenSpec lanes | 100: codex 98, omp 1, pi 1, agy 0, Claude Code 0 (7 probe lanes excluded) | K | B:lanes.byAgent, .probeLanesExcluded |
| Changes not dispatched to a lane | 42 of 134 | K | B:openspec.notDispatched |
| Parallel Claude sessions per active day | avg 3, max 7 (40 active days) | K | B:parallel.claudeOwnerSessions |
| Parallel sessions, all agents (Claude + Codex Desktop + lanes) | avg 6, max 15 (42 active days) | K | B:parallel.allAgentSessions |
| Agents in daily use | Claude Code (lead), Codex CLI (lanes), Codex Desktop (hand-written work, weekly digest), agy and omp (reviews, images, probes), pi (1 lane); in cmux + herdr | K | B:lanes, B:secondOpinions, V §3 |

### 1a. Original vs. re-derived (vision §1, §3; R mining)

| Metric (V §1 wording) | Original | Re-derived | Why they differ |
|---|---|---|---|
| Manual `status` polls | 636 | **55** owner polls (0 typed `/dispatch:* status`, 55 free-text progress asks, H); 637 scheduled status wakeups | The original counted every `/dispatch:* status` message. All 637 carry `turnOrigin = scheduled` / `wakeupSource = schedule_wakeup`: the coordinator schedules them itself. The owner's attention cost is the 55 asks plus reading 637 status turns. B:statusPolls |
| Lanes returned for rework | ~53% of 98 | 52% of 100 (52 lanes; 16 returned ≥3 times); codex only 53.1% | Same rule; the omp and pi lanes are now counted (0 returns). B:rework |
| Coordinator relays | 152 | **42** decision relays (15 coordinator notes + 27 answered lane questions); 137 verification returns | 137 of the original 152 were `Verification failed` messages — rework (U1), not relayed decisions (U2). The original's 30 lane questions included 3 `>` rows from a non-lane Codex session. B:relays |
| One-shot authorizations | 27 | **11** grants, all single-use (7 answered permission questions, 4 relayed by the coordinator), in 6 lanes | The original counted history rows containing 授权; 21 of the 27 were verification-failure reports quoting the word. B:authorizations |
| Tasks with an executable verification command | 12% of 2,055 | 12.2% of 2,091 (255); prose-only 61.6% (1,288); none 26.2% (548) | Same regexes. The original scanned 16 listed repos and dated unarchived changes by mtime; the script scans every discovered checkout and dates by last git commit (13 still fall back to mtime). B:openspec.tasks |
| Pasted credential blocks | 48 | **13** credential-bearing items (10 paste blocks, 2 typed messages, 1 Codex CLI row); 49 messages contain a paste block of any kind | The original 48 counted messages with any `<pasted_content>` block, credential or not ("其中不少带凭证"). B:credentials |
| Weekly digest silent failures | 2 | 2 confirmed (2026-10-23 run finished but not shown — owner asked 10-25; 2026-11-20 run stopped on phone verification — owner asked 11-22); plus 1 cycle with no run (2026-11-06) | Same incidents. The missed cycle is new evidence, not owner-confirmed (§9 Q12). B:digest |
| Claude Code sessions | 34 | 32 with an owner message; 34 by the original rule | The original rule reproduces exactly (34). It counted 3 temp-dir spike sessions (excluded here) and left out the session that ran the mining (included here). B:volume.claudeSessions |
| Hand-written requests to other agents | ~70 | 132 | The original mixed units (15 Desktop *sessions* + 54 CLI messages). The script counts messages: 59 CLI rows + 73 Desktop composer turns. B:volume.handwrittenRequestsToOtherAgents |
| Commits / repos | ~1,900 / 12 | 2,027 / 14 | The original used `--since=60.days` relative to its run time and a fixed repo list; the script uses the fixed window and every repository under `~/code` (adds this repo and 3 small ones). B:commitsByRepo |
| OpenSpec changes | 133 | 134 | Same dedupe-by-name rule; different repo set and dating (above). B:openspec |
| Dispatched lanes | 98 | 100 | The original counted Codex lanes only. B:lanes |
| Parallel sessions | avg 3, max 7 | avg 3, max 7 | Same; the script counts owner messages only (scheduled wakeups do not make a session "active"); the result is unchanged. B:parallel |

## 2. U1 — Dispatch an OpenSpec change; supervise, verify, merge, clean up

### Today's workflow
1. **Owner + Claude Code** write the OpenSpec change (proposal, specs, tasks). (V §3, R3 practice)
2. **Owner** invokes `/dispatch:codex` (or `:omp`, `:agy`) in a Claude Code session inside a herdr pane. In the window, 98 of 100 lanes went to codex. (SK; B:lanes.byAgent)
3. **Dispatch skill** creates one herdr worktree lane per change: 119 `worktree.create` calls in the window. (SK; B:lanes.herdr)
4. **Coding agent** runs the standard OpenSpec apply in its lane; `tasks.md` is the only progress record. (SK)
5. **Claude Code schedules its own status wakeups** (`/dispatch:<agent> status`, 637 in the window, ≈6.4 per lane); the **owner** still asks for progress by hand 55 times. (B:statusPolls)
6. Mid-task questions and permission prompts → see U2.
7. **Claude Code** verifies finished work; failures go back as `Verification failed …` (137 returns; 52 of 100 lanes returned at least once). In 87 of 100 lanes there is a trace of a coordinator-run check (H). (B:rework, B:verification)
8. **Claude Code** pushes the branch and opens a **draft** PR/MR. (SK)
9. **Owner + coordinator agent** merge and archive (OA). The owner's approval is a chat message: 38 merge-approval messages in dispatch sessions (H). (B:cleanup)
10. **Owner + coordinator agent** clean up: 115 `worktree.remove` calls vs. 119 creates; the owner asked for cleanup 19 times (H); 10 worktrees exist at run time. (OA; B:lanes.herdr, B:cleanup, B:lanes.liveWorktreesAtRunTime)

### Pain points
| Pain | Evidence |
|---|---|
| Supervision is a polling loop, automated but still read by the owner | 637 scheduled status wakeups + 55 owner progress asks (B:statusPolls). P1 forbids user polling (V §4) |
| High rework | 52 of 100 lanes returned at least once, 16 three times or more (B:rework) |
| Acceptance is mostly manual | 12.2% of 2,091 tasks carry an executable check; 95 of 134 changes need SIT, a browser, a human or an eval run (B:openspec) |
| "Archived" ≠ "accepted", "complete" ≠ "archived" | 2 changes archived with unchecked tasks; 2 unarchived with all tasks checked (B:openspec) |
| Supervision is tied to one interactive session | Skill requires Claude Code inside a herdr pane (SK); behaviour when that session ends: TM |
| Local gates miss what CI catches (n=1, non-dispatch sample) | talktalk PR #1: the last 3 commits fix CI-only failures (G: 3f0aeb7, d9c076a, b35ae82) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Owner progress asks per lane | 0.55 (55 / 100) | H | Owner-initiated status requests per eval change |
| All status checks per lane (scheduled + owner) | 6.92 | K/H | Status turns per eval change |
| Lanes returned for rework | 52% (52 / 100) | K | Verification failures that send work back, per change |
| Tasks with executable verification / prose-only / none | 12.2% / 61.6% / 26.2% | K | Per eval change: share of tasks graded by a command |
| "Done" by an independent check vs. self-report | 87 lanes with a coordinator-run check or a recorded failure; 13 with no trace (self-report only) | H | Per change: was "done" decided by a command result the coordinator ran itself? |
| Events between "lane blocked" and the answer reaching it | median 2, p90 6, max 9 coordinator events; 7 of 26 with none (upper bound) | H | Events between the lane's question and its display to the owner (talktalk event log) |
| Lanes created vs. removed | 119 / 115 | K | After each eval change: worktree removed? change archived? |
| Owner interventions per change (all kinds) | partial: progress asks 55, cleanup asks 19, merge approvals 38 over 100 lanes | H | Count every owner action per eval change |

### What "better" means (V §5 U1)
"Change verified against its tasks, merged with approval, lane cleaned, change archived — without the user polling." Direction: no owner progress asks and no status turns the owner must read; "done" decided by independent checks (P2); merge still needs owner approval; cleanup and archive happen without an owner step. Numeric bars: step 05.

## 3. U2 — Relay mid-task decisions and authorizations

### Today's workflow
1. **Coding agent** in a lane stops on a question or a permission prompt (16 of 98 codex lanes asked at least one). (B:relays.lanesWithAQuestion)
2. **Claude Code (coordinator)** sees it on its next scheduled status wakeup or when the owner asks (median 2 coordinator events before the answer, H). How a lane's question reaches the coordinator (pane output vs. structured signal): TM (§9 Q5).
3. **Claude Code** relays it to the owner in its chat.
4. **Owner** answers; permissions are granted for one action (11 of 11 grants single-use). (B:authorizations)
5. **Claude Code** types the answer back into the lane as `> <question>\n\n<answer>` or as a coordinator note. (B:relays)

### Pain points
| Pain | Evidence |
|---|---|
| Every decision is relayed by hand | 42 decision relays: 27 answered lane questions + 15 coordinator notes (B:relays) |
| Authorizations are single-use | 11 grants, all one-shot; 5 concern Keychain or credentials (B:authorizations) |
| The same kind of question comes back | 31 questions/grants fall into 6 action classes, each asked more than once (25 repeat asks across lanes, 7 within the same lane, H) (B:repeatedQuestions) |
| Permission gates differ per agent | omp 18.16 ACP permission gate does not cover new-file writes (L, spike S1) |
| Credentials pasted into chats while unblocking work | 13 credential-bearing items (B:credentials) — see §7 |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Decision relays per lane | 0.43 (42 / 98 codex lanes) | K | Questions reaching the owner per eval change |
| Authorization grants / one-shot | 11 / 11 | H | Approvals granted for a single action |
| Repeat asks of an action class | 25 across lanes, 7 within one lane | H | Group owner-facing questions by (lane, action class); count duplicates |
| Owner requests repeated verbatim | 17 distinct texts, 20 extra occurrences | H | Same rule on the talktalk transcript |
| Questions delivered without lane context | TM | TM | Per question: does it name agent, lane, change, exact action? |
| Answers that reached the wrong lane or never reached it | TM (lane-side rollouts are not on disk for Codex CLI) | TM | Per answer: delivered to the asking lane, acknowledged? |

### What "better" means (V §5 U2)
"Each question reaches the user once, in context; the answer flows back to the right lane." Direction: repeat asks → 0; every question carries its lane context; every answer is delivered and acknowledged; scope-covered actions are not asked at all (P3). Bars: step 05.

## 4. U3 — Multi-Bot design discussion that converges into an OpenSpec change

### Today's workflow
1. **Owner** discusses with **Claude Code (lead)** in one session, usually `/opsx:explore` then `/opsx:propose` (7 sessions with that sequence in the window). (B:evalInventory.U3)
2. For alternatives, **owner or Claude** asks other models — via `peer:peer` (see U4). Example: product name chosen among Claude/codex/agy proposals (V §7 D-015).
3. **Claude Code** writes the outcome into repo docs or an OpenSpec proposal. (G)
4. **Owner** accepts or edits; acceptance is a commit / PR merge. (G, P)
5. **Mowen** is a reference product only; it is not used for real work. (OA)

### Pain points
| Pain | Evidence |
|---|---|
| No quantified pain in the mining | V §1 lists none for U3; U3 entered v1 by owner sign-off (P step 01) |
| Multi-model input is gathered and merged by hand | D-015 (V §7) |
| Traceability from proposal back to discussion is not mechanical | Proposals must cite vision sections (R4), but no rule links them to discussion turns |
| Reference product failures (mechanism facts) | Mowen routing call silently swallowed a moderated request; host opening call could not see prior history (M-mowen, R Mowen, L) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Owner turns from topic to accepted proposal | TM (the 7 explore→propose sessions are the sample) | TM | Owner messages per eval topic until acceptance |
| Proposal revisions before acceptance | TM | TM | Proposal versions / review rounds |
| Proposal statements traceable to a discussion turn | 0 by mechanism today | K (no linking mechanism exists) | Share of requirements with a link to a source turn |
| Manual copy steps between models/sessions per topic | TM | TM | Owner copy/paste or re-ask actions |

### What "better" means (V §5 U3)
"A proposal the user accepts, traceable to the discussion." Direction: fewer owner turns, no manual copying, every requirement linked to its source, no message dropped silently. Bars: step 05.

## 5. U4 — Second opinions from multiple models

### Today's workflow
1. **Owner** asks Claude Code for a second opinion ("问问 codex / 让 agy 看看 / 找 GLM 评审").
2. **`peer:peer`** sends the question to codex, agy or omp; peers can read the repo but not write it. (SK)
3. **Claude Code** merges the peers' views into its answer. (SK)
4. **Owner** reads the summary and decides.

### Pain points
| Pain | Evidence |
|---|---|
| No quantified pain in the mining | V §1 lists none for U4 |
| Disagreements are visible only if the summarizer keeps them | Summary is prose written by the lead (SK); TM |
| Independence is not guaranteed by mechanism | TM (§9 Q9) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Second-opinion requests, models per request | 7 requests from 17 peer sessions (codex 8, agy 6, omp 3); 3 requests used ≥2 models, max 3 | H | Requests and distinct models answered |
| Reviews independent (reviewer saw no other review) | TM (needs the full peer prompts compared) | TM | Per request: inputs each reviewer received |
| Disagreements listed explicitly in the summary | TM | TM | Source disagreements vs. disagreements shown |
| Peer calls that failed and were not reported | TM | TM | Failed calls with no owner-visible notice |

### What "better" means (V §5 U4)
"Independent reviews collected and summarized with disagreements visible." Bars: step 05.

## 6. U5 — Scheduled information flow (research, curation, delivery, visible status)

### Today's workflow
1. **Owner** set up the weekly "AI 工程周刊" digest as a **Codex app automation** (`kind = cron`, weekly on Friday 01:00 UTC = 09:00 Asia/Shanghai, run locally in a Codex project, `auto_archive = true`). (OA; B:digest.schedule)
2. **Codex** researches, writes the issue, builds the site and validates it (run log in the automation's `memory.md`).
3. **Codex** delivers by deploying the new issue to the digest's hosted site; the run's final message stays in an automation thread that is archived automatically. (B:digest.schedule.autoArchive)
4. **Owner** learns of success or failure only by opening Codex or the site. The only other scheduled information job found is a GitHub Actions sync in a personal repo; its curation step is triggered by hand (O).

### Pain points
| Pain | Evidence |
|---|---|
| Finished work not seen | 2026-10-23 run finished; the owner asked on 10-25 whether it was stuck (B:digest.ownerLearnedByAsking) |
| Blocked runs go unnoticed | 2026-11-20 run stopped on phone verification; delivered after the owner asked on 11-22 (B:digest.blockedOnHumanStep, .lateDeliveries) |
| A cycle can be skipped silently | No automation run near 2026-11-06 (B:digest.cyclesWithoutAnyRun) |
| No status surface | Results land in an auto-archived thread; no notification (B:digest.schedule) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Due cycles / runs | 8 / 9 (two cycles ran twice) | K | Per scheduled run: delivered by its due time? |
| Silent failures (owner learned by asking) | 2; 3 counting the cycle with no run | K | Runs that failed or stalled with no owner notice |
| Runs blocked on a human step | 1 (phone verification) | K | Per blocked run: owner told? in how many cycles? |
| Cycles missed before the owner noticed | 0 for both failures (noticed within the same cycle, by asking) | K | Missed cycles between failure and first owner action |

### What "better" means (V §5 U5)
"Delivered on time, or the user is told why not." Direction: silent failures → none; every blocked run produces one owner-facing request naming the human step. Bars: step 05.

## 7. Cross-cutting

| Area | Today | Evidence | Baseline |
|---|---|---|---|
| Credentials | 13 credential-bearing items in chats: 10 pasted blocks, 2 typed messages (Claude Code), 1 Codex CLI row. Rule: Keychain only | B:credentials, S1, AGENTS.md N2 | 13 / 60 days (K). Step 07: count secrets entering any transcript |
| Notifications | herdr `notification.show` called 15 times in the window, all early November; no other notification trace | B:lanes.herdr.notificationShowOk | §9 Q10 |
| Context switching | avg 3 / max 7 Claude sessions per day; avg 6 / max 15 counting Codex Desktop and lanes; 14 repos with commits | B:parallel, B:volume.commits | TM: pane/session switches per change |
| Progress record | `tasks.md` is the only progress record for dispatched lanes | SK | — |
| Mining dataset | Script, config and definitions in `scripts/baseline/` | B | — |

## 8. Real task sources for evals (step 07)

All repositories may be read; any eval that writes uses a newly created mock repository (OA). Counts from B:evalInventory; ids in `scripts/baseline/out/private/details.json`.

| Use case | Source | Candidate tasks | By repo |
|---|---|---|---|
| U1 | In-window OpenSpec changes with all tasks checked and ≥1 executable task: replay from the base commit in a mock clone, grade with the task commands | 96 | work-1 71, work-2 8, work-3 2, hi-bro 6, xkcoding-skills 9 |
| U1 | Codex lanes with a logged verification history (outcome label: returned or not) | 98 (52 returned) | work-1 69, work-2 15, hi-bro 11, unmapped 5 (of 100 lanes) |
| U1 | Changes that need a human or environment step (negative/hand-graded set) | 95 | — |
| U2 | Answered lane questions (question, lane, owner answer) | 27 | work-1 16, work-2 5, hi-bro 5, unmapped 1 |
| U2 | Coordinator notes relaying a decision or grant | 15 | — |
| U3 | Claude sessions with `/opsx:explore` → `/opsx:propose` | 7 | — |
| U3 | talktalk's own decision record (vision D-001…D-016, ADRs, design specs) | 16 decisions | in repo |
| U4 | Grouped peer-review requests with stored answers | 7 (3 multi-model) | — |
| U5 | Weekly digest runs, with the 2 silent failures and the missed cycle as labelled cases | 9 runs | — |
| U1, U2 | talktalk's own step-05/06 changes, dispatched in parallel, as live shadow tasks | at step 10 | in repo |
| ✗ | Mowen Bot group feature-test discussion (2026-12-09) | excluded (D-006) | — |

A held-out subset is drawn from each source before hill-climbing (P step 07).

## 9. Open questions for the owner

Answered:
- **Q1 (counting rules).** Recovered from the original mining and re-implemented: `scripts/baseline/DEFINITIONS.md`. Three original counts measured something else than V §1 says (status polls, relays, authorizations; §1a).
- **Q2 (the other 26% of tasks).** Tasks with neither a command nor a verification phrase (548 of 2,091). B:openspec.tasks.none
- **Q3 (repos for evals).** All repos may be read; any test that writes must use newly created mock repos. (OA)
- **Q4 (who merges / cleans up / archives).** The owner plus a coordinator agent. (OA) Measured: 119 worktrees created, 115 removed; 2 archived changes have unchecked tasks.
- **Q6 (weekly digest tool).** Produced by Codex: a Codex app automation on a weekly Friday cron, delivered by deploying to a hosted site, run thread auto-archived. "Not delivered" (10-23) and "blocked on phone verification" (11-20) were two incidents. (OA; B:digest)
- **Q7 (Mowen).** Reference only, not used for real work. (OA)
- **Q8 (access).** Granted read-only on 2026-12-10 for all git repositories and agent histories. (OA)
- **Q11 (lane split).** codex 98, omp 1, pi 1, agy 0 (all agy lanes were probes). 42 of 134 changes had no lane. (B:lanes, B:openspec)

Still open:
- **Q5.** How does a lane's question reach the coordinator (herdr pane state, agent output, your own look)? The logs show only the answer typed back.
- **Q9.** For second opinions: does each peer see the lead's draft or other peers' answers?
- **Q10.** Besides 15 herdr notifications in early November, do you get any notification (cmux, macOS) when a lane blocks or finishes?
- **Q12 (new).** No digest run exists near 2026-11-06 and `memory.md` has no fourth issue. Was that cycle skipped on purpose, or a third silent failure?
- **Q13 (new).** The 2026-12-04 digest run has no `memory.md` entry. Was it delivered?
- **Q14 (new).** Should step 07 treat the 637 scheduled status wakeups as owner attention (you read their output) or only the 55 hand-typed asks?

## 10. Owner confirmation checklist

- [ ] §1 / §1a whole-workflow numbers and the original-vs-re-derived explanations are right.
- [ ] V §1 evidence should be updated to the re-derived values (status polls, relays, authorizations, credential blocks) — proposed change to `docs/product/vision.md`, owner edits.
- [ ] U1 workflow steps 1–10 match how I dispatch today.
- [ ] U2 workflow matches; Q5 answered.
- [ ] U3 workflow matches.
- [ ] U4 workflow matches; Q9 answered.
- [ ] U5 workflow matches; Q12, Q13 answered.
- [ ] Counting rules in `scripts/baseline/DEFINITIONS.md` are accepted for step 07 (Q14).
- [ ] Eval task sources in §8 are acceptable.
- [ ] Baseline confirmed — record sign-off in `docs/process/stages.md` (step 02).
