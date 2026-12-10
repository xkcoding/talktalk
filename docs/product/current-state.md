# Current state and baseline (step 02)

- **Status:** Draft, awaiting owner confirmation (exit gate of step 02, `docs/process/stages.md`).
- **Written:** 2026-12-10. Evidence window: 2026-10-10 → 2026-12-09 (60 days) unless noted.
- **Serves:** `docs/product/vision.md` §1 (problem + evidence), §3 (target user), §5 (U1–U5).
- **Feeds:** step 05 (targets are set there, not here) and step 07 (evals measure the same quantities on real tasks, H2).

## 0. How to read this

**Sources.** Every fact cites one of these. No other source was used.

| ID | Source |
|---|---|
| V | `docs/product/vision.md` (§ given) |
| R | `docs/research/README.md` (section given) |
| L | `docs/agents/LESSONS.md` |
| P | `docs/process/stages.md` |
| S | `docs/security.md` |
| M-mowen | owner notes `~/.claude/projects/-Users-yangkai-shen-code-xkcoding-talktalk/memory/mowen-reverse-findings.md` (read-only, authorized) |
| M-goal | same directory, `project-talktalk-goal.md` |
| M-input | same directory, `feedback-design-inputs.md` |
| SK | Skill descriptions of `dispatch:codex`, `dispatch:omp`, `dispatch:agy`, `peer:peer` as listed to Claude Code on 2026-12-10. Skill source files under `~/.claude` were **not** read (N1) |
| G | This repo's git history and GitHub PR #1 (`gh pr view 1`) |

**Baseline status markers.**
- **K** known — a recorded count from a source above.
- **E** estimated from evidence — derived arithmetic on K values; the derivation is shown.
- **TM** to measure — not available today; how to obtain it is stated. "(auth)" means it needs read-only access the owner must grant (N1, S2).

**Excluded by rule.** Content of the Mowen Bot group feature test (2026-12-09) is not used as requirements or design input (V §7 D-006, M-input). The `dispatch:*` skills are described below only as the **current workflow**, not as a design basis (D-006).

**Caveat on the §1 numbers.** The 60-day counts in V §1 come from work-history mining (R "User work-history mining"). The raw dataset and the counting rules (what counts as a "status poll", a "relay", "returned for rework") are not in this repo. Step 07 must count the same way, so the definitions are an open question (§9 Q1).

## 1. Whole-workflow numbers (60 days)

| Quantity | Value | Status | Source |
|---|---|---|---|
| Claude Code sessions | 34 | K | R mining |
| Hand-written requests to other agents | ~70 | K | R mining |
| Commits / repos | ~1,900 / 12 | K | R mining |
| OpenSpec changes | 133 | K | R mining |
| OpenSpec tasks | 2,055 | K | V §1 |
| Dispatched OpenSpec lanes | 98 | K | V §1 |
| Parallel sessions per day | avg 3, max 7 | K | V §3 |
| Agents in daily use | Claude Code, Codex, agy, omp (in cmux + herdr) | K | V §3, D-004 |
| Changes not dispatched to a lane | ≈35 (133 − 98) | E | assumes one lane per change; TM to confirm |
| Tasks per change | ≈15.5 (2,055 / 133) | E | |

## 2. U1 — Dispatch an OpenSpec change; supervise, verify, merge, clean up

### Today's workflow
1. **Owner + Claude Code** write the OpenSpec change (proposal, specs, tasks). (V §3, R3 practice)
2. **Owner** invokes `/dispatch:codex`, `/dispatch:omp` or `/dispatch:agy` in a Claude Code session that runs inside a herdr pane (required by the skill). (SK)
3. **Dispatch skill** creates one herdr worktree lane per change. (SK)
4. **Coding agent** (codex / omp / agy) runs the standard OpenSpec apply in its lane. omp runs under an OS sandbox, a write/read guard and a tool allowlist. `tasks.md` is the only progress record. (SK)
5. **Owner** asks "how are the lanes doing" (`status` sub-command or free text); **Claude Code** reports. (SK; V §1: 636 manual polls)
6. Mid-task questions and permission prompts → see U2.
7. **Claude Code** independently verifies finished work; work that fails goes back to the lane. (SK; V §1: ~53% of lanes returned at least once)
8. **Claude Code** pushes the branch and opens a **draft** PR/MR (gh, glab, or an internal forge tool). (SK)
9. **Owner** reviews and merges (agents may not merge, N3, S5). — **manual**
10. Lane / worktree removal and `openspec archive` — who does it and when: TM (§9 Q4).

### Pain points
| Pain | Evidence |
|---|---|
| Owner polls instead of being told | 636 manual `status` polls in 60 days (V §1). P1 forbids user polling (V §4) |
| High rework | ~53% of 98 lanes returned for rework at least once (V §1) |
| Acceptance is mostly manual | 12% of 2,055 tasks have an executable verification command (V §1); 62% are prose-only (V §9 Q1) |
| Supervision is tied to one interactive session | Skill requires Claude Code inside a herdr pane (SK); behaviour when that session ends: TM |
| Local gates miss what CI catches (n=1, non-dispatch sample) | talktalk PR #1: 31 commits, 0 reviews, opened 07:02Z, merged 07:30Z; the last 3 commits fix CI-only failures (workflow permission, case-insensitive path match on Linux) (G: 3f0aeb7, d9c076a, b35ae82) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Owner status polls per lane | ≈6.5 (636 / 98) | E (assumes all polls concern lanes) | Count owner-initiated status requests per eval change in the talktalk event log |
| Lanes returned for rework | ~53% (≈52 of 98) | K | Count verification failures that send work back, per change |
| Tasks with executable verification | 12% (≈247 of 2,055) | K | Per eval change: share of tasks graded by a command vs. by prose |
| Tasks prose-only | 62% | K (V §9 Q1) | Same; 12% + 62% leaves 26% unclassified — §9 Q2 |
| "Done" decided by independent check vs. agent self-report | Skill claims independent verification (SK); actual ratio TM (auth: lane transcripts) | TM | Per change: was "done" decided by a command result the coordinator ran itself? |
| Owner interventions per change (all kinds: polls, relays, approvals, merge, cleanup) | TM (auth) | TM | Count every owner action per eval change |
| Changes merged but not archived; worktrees/lanes left after merge | TM (auth: owner repos, `git worktree list`, `openspec list`) | TM | After each eval change: archive present? worktree removed? |
| Events between "lane blocked/finished" and owner noticing | TM (auth: session transcripts) | TM | Count agent/owner events between the state change and the first owner action |

### What "better" means (V §5 U1)
"Change verified against its tasks, merged with approval, lane cleaned, change archived — without the user polling." Direction: polls per lane move toward the vision's "without polling"; "done" decided by independent checks, not self-report (P2); merge still needs owner approval; cleanup and archive happen without an owner step. Numeric bars: step 05.

## 3. U2 — Relay mid-task decisions and authorizations

### Today's workflow
1. **Coding agent** in a herdr lane stops on a question or a permission prompt. (V §1)
2. **Claude Code (coordinator)** notices it — when supervising or when the owner polls (U1 step 5). Exact trigger: TM (§9 Q5).
3. **Claude Code** relays the question to the owner in its own chat. (V §1: "coordinator relays")
4. **Owner** answers, often as a one-shot authorization for one action. (V §1)
5. **Claude Code** carries the answer back to the lane. Mechanism (herdr input, re-prompt): TM (§9 Q5).

### Pain points
| Pain | Evidence |
|---|---|
| Every decision is relayed by hand | 152 coordinator relays in 60 days (V §1) |
| Authorizations are single-use | 27 one-shot authorizations (V §1) — the same class of action may be asked again |
| Permission gates differ per agent | omp 18.16 ACP permission gate does not cover new-file writes, only bash/edit/delete/move (L, spike S1) |
| Credentials pasted into chats while unblocking work | 48 pasted blocks, many with API keys, auth headers or cookies (V §1) — see §7 |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Relays per lane | ≈1.55 (152 / 98) | E | Count questions reaching the owner per eval change |
| One-shot authorizations | 27 / 60 days | K | Count approvals granted for a single action |
| Same question / same authorization class asked more than once | TM (auth: session transcripts) | TM | Group owner-facing questions by (lane, action class); count duplicates |
| Questions delivered without lane context (owner must ask "which lane?") | TM (auth) | TM | Per question: does it name agent, lane, change, exact action? |
| Answers that reached the wrong lane or never reached it | TM (auth) | TM | Per answer: delivered to the asking lane, acknowledged? |
| Events from question raised to question shown to owner | TM (auth) | TM | Count events between the agent's request and its display |

### What "better" means (V §5 U2)
"Each question reaches the user once, in context; the answer flows back to the right lane." Direction: duplicates → once; every question carries its lane context; every answer is delivered and acknowledged; scope-covered actions are not asked at all (P3). Bars: step 05.

## 4. U3 — Multi-Bot design discussion that converges into an OpenSpec change

### Today's workflow
1. **Owner** discusses with **Claude Code (lead)** in one session. (G: this repo's history, e.g. vision D-001…D-016 are recorded as "user decision")
2. For alternatives, **owner or Claude** asks other models — manually or via `peer:peer` (see U4). Example: product name chosen "among Claude/codex/agy proposals" (V §7 D-015).
3. **Claude Code** writes the outcome into repo docs (vision decision, ADR, design spec) or an OpenSpec proposal. (G)
4. **Owner** accepts or edits; acceptance is a commit / PR merge. (G, P)
5. **Mowen** offers group chat (automatic mode, or moderated: opening → rounds ≤3 → closing) (M-mowen, R Mowen). Whether the owner uses it for real design work, beyond the 2026-12-09 feature test: TM (§9 Q7).

### Pain points
| Pain | Evidence |
|---|---|
| No quantified pain in the 60-day mining | V §1 lists none for U3; U3 entered v1 by owner sign-off (P step 01) |
| Multi-model input is gathered and merged by hand | D-015 (V §7); exact steps TM |
| Traceability from proposal back to discussion is not mechanical | Proposals must cite vision sections (R4), but no rule links them to discussion turns (AGENTS.md §3) |
| Reference product failures (mechanism facts, not test opinions) | Mowen routing call silently swallowed a moderated request; host opening call could not see prior history; a model without context length failed in groups (M-mowen, R Mowen, L) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Owner turns from topic to accepted proposal | TM (auth: session transcripts) | TM | Count owner messages per eval topic until acceptance |
| Proposal revisions before acceptance | TM | TM | Count proposal versions / review rounds |
| Proposal statements traceable to a discussion turn | 0 by mechanism today | E (no linking mechanism exists) | Share of proposal requirements with a link to a source turn |
| Manual copy steps between models/sessions per topic | TM | TM | Count owner copy/paste or re-ask actions |
| Requests silently dropped by routing | 1 observed in Mowen (reference product, not owner workflow) | K (M-mowen) | Count turns with no response and no visible reason |

### What "better" means (V §5 U3)
"A proposal the user accepts, traceable to the discussion." Direction: accepted proposal reached with fewer owner turns and no manual copying; every requirement links to its discussion source; no message is dropped silently. Bars: step 05.

## 5. U4 — Second opinions from multiple models

### Today's workflow
1. **Owner** asks Claude Code for a second opinion ("问问 codex / 让 agy 看看 / 找 GLM 评审").
2. **`peer:peer` skill** sends the question to codex, agy (Gemini) or omp (GLM and other third-party models); peers can read the repo but not write it. (SK)
3. **Claude Code** keeps writing the deliverable and merges the peers' views into its answer. (SK)
4. **Owner** reads Claude's summary and decides. (V §7 D-015 example)

### Pain points
| Pain | Evidence |
|---|---|
| No quantified pain in the mining | V §1 lists none for U4 |
| Disagreements are visible only if the summarizer keeps them | Summary is prose written by the lead (SK); no structured disagreement record — TM to confirm |
| Independence is not guaranteed by mechanism | Whether a peer sees the lead's draft or other peers' views: TM (§9 Q9) |
| Peer failure handling unknown | Timeout / login failure of a peer CLI: shown or dropped? TM |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Second-opinion requests in 60 days, models per request | TM (auth: session transcripts) | TM | Count requests and distinct models answered |
| Reviews independent (reviewer saw no other review) | TM | TM | Per request: inputs each reviewer received |
| Disagreements listed explicitly in the summary | TM | TM | Per request: disagreements in source reviews vs. disagreements shown |
| Peer calls that failed and were not reported | TM | TM | Count failed calls with no owner-visible notice |
| Owner steps to get a multi-model opinion | ≥1 invocation + reading one merged summary | E (SK) | Count owner actions per request |

### What "better" means (V §5 U4)
"Independent reviews collected and summarized with disagreements visible." Direction: each review independent by construction; every source disagreement appears in the summary; failed reviewers are reported, not dropped. Bars: step 05.

## 6. U5 — Scheduled information flow (research, curation, delivery, visible status)

### Today's workflow
1. **Owner** sets up a recurring information job (e.g. a weekly digest). Tool used: TM (§9 Q6).
2. **Job** researches and curates.
3. **Job** delivers to a channel. Channel: TM.
4. **Owner** discovers success or failure only by looking. (V §1)

### Pain points
| Pain | Evidence |
|---|---|
| Finished work not delivered, silently | Weekly digest finished but never delivered (V §1) |
| Blocked runs go unnoticed | Run blocked on phone verification, unnoticed (V §1) |
| No status surface | Both failures were silent (V §1); P1 asks to speak when a result is ready or an action is needed (V §4) |

### Baseline
| Metric | Value | Status | Step-07 measurement |
|---|---|---|---|
| Silent failures in 60 days | ≥1 (1 or 2 — §9 Q6 whether the two are one incident) | K | Count runs that failed or stalled with no owner notice |
| Scheduled runs; delivered on time | TM (owner lists jobs) | TM | Per scheduled run: delivered by its due time? |
| Runs blocked on a human step (login, verification) and how the owner learned | ≥1 (phone verification) | K | Per blocked run: owner told? in how many scheduled cycles? |
| Scheduled cycles missed before owner noticed | TM | TM | Count missed cycles between failure and first owner action |

### What "better" means (V §5 U5)
"Delivered on time, or the user is told why not." Direction: silent failures → none; every blocked run produces one owner-facing request naming the human step. Bars: step 05.

## 7. Cross-cutting

| Area | Today | Evidence | Baseline |
|---|---|---|---|
| Credentials | 48 pasted blocks in chats, many with API keys, auth headers, cookies. Each agent CLI owns its own login; rule: Keychain only | V §1, S1, AGENTS.md N2 | 48 / 60 days (K). Step 07: count secrets entering any transcript (target 0 is a step-05 decision) |
| Notifications | No central notification; owner polls (636) | V §1 | TM: whether herdr/cmux/macOS notifications are used today (§9 Q10) |
| Context switching | avg 3 / max 7 parallel sessions; 4 agent CLIs; 12 repos; cmux + herdr panes | V §3, R mining | TM: pane/session switches per change (auth) |
| Progress record | `tasks.md` is the only progress record for dispatched lanes | SK | — |
| Data locations | Agent session data in `~/.claude`, `~/.codex`, `~/.gemini`, `~/.omp`; Mowen in `~/Library/Application Support/cn.mowen.desktop`. All off-limits without authorization | AGENTS.md N1, S2, M-mowen | Any baseline needing them is TM (auth) |
| Mining dataset | Location and counting rules not in repo | R mining | §9 Q1 |

## 8. Sources of real tasks for evals (H2)

| # | Source | Use case | Access |
|---|---|---|---|
| 1 | Past OpenSpec changes in the owner's 12 repos (133 changes, 2,055 tasks), replayed from their base commit; the 12% executable checks become graders | U1 | Owner names repos and authorizes read-only use |
| 2 | Outcomes of the 98 dispatched lanes (which were returned for rework, why) | U1 | (auth) lane transcripts / herdr logs |
| 3 | The 152 relayed questions and 27 one-shot authorizations: question, lane, correct answer | U2 | (auth) Claude Code session transcripts, read-only |
| 4 | talktalk's own decision record: vision D-001…D-016, ADRs 0001–0003, design specs, git history | U3 | In repo, allowed now |
| 5 | talktalk's own step-05/06 changes (to be dispatched in parallel per owner direction) as live shadow tasks for U1/U2 | U1, U2 | In repo; runs at step 10 |
| 6 | Past second-opinion requests (e.g. D-015 naming, ADR reviews) | U4 | (auth) session transcripts |
| 7 | The owner's real scheduled jobs (weekly digest and others), including the two failures | U5 | Owner lists jobs and channels |
| ✗ | Mowen Bot group feature-test discussion (2026-12-09) | — | Excluded (D-006) |

A held-out subset is drawn from each source before hill-climbing (P step 07).

## 9. Open questions for the owner

- **Q1.** What exactly counted as a "status poll", a "coordinator relay", a "one-shot authorization" and "returned for rework" in the 60-day mining? Where are the dataset and the script, so step 07 can count the same way?
- **Q2.** Tasks: 12% executable + 62% prose-only = 74%. What are the other 26% (manual checks, partial commands)?
- **Q3.** Which of the 12 repos may be used for evals? Do you authorize read-only access to them?
- **Q4.** After a dispatched change: who merges (forge UI?), who removes the worktree/lane, who runs `openspec archive`, and how often is one of these forgotten?
- **Q5.** How does a lane's question reach the coordinator today (herdr pane state, agent output, your own look), and how does the answer get back?
- **Q6.** Which tool runs the weekly digest, which channel delivers it, and were "not delivered" and "blocked on phone verification" one incident or two? What other scheduled jobs exist and at what cadence?
- **Q7.** Do you use Mowen for real work today (group discussion, delegation, scheduled jobs), or only as a reference?
- **Q8.** Do you authorize read-only analysis of Claude Code session transcripts and dispatch lane logs to fill the TM (auth) rows? If yes, which paths and which date range?
- **Q9.** For second opinions: how often, which models, and does each peer see the lead's draft or other peers' answers?
- **Q10.** Do you get any notification today (herdr, cmux, macOS) when a lane blocks or finishes, or only by looking?
- **Q11.** Of the 98 lanes, roughly how many went to codex, omp and agy? Were any of the ≈35 undispatched changes applied in-session by Claude Code?

## 10. Owner confirmation checklist

- [ ] §1 whole-workflow numbers are right (or corrected inline).
- [ ] U1 workflow steps 1–10 match how I dispatch today; Q4 answered.
- [ ] U2 workflow matches; Q5 answered.
- [ ] U3 workflow matches; Q7 answered.
- [ ] U4 workflow matches; Q9 answered.
- [ ] U5 workflow matches; Q6 answered.
- [ ] Counting rules for the §1 metrics are recorded (Q1, Q2).
- [ ] Access decisions for TM (auth) rows are made (Q3, Q8).
- [ ] Eval task sources in §8 are acceptable.
- [ ] Baseline confirmed — record sign-off in `docs/process/stages.md` (step 02).
