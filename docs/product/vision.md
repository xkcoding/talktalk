# 躬行 (codename talktalk) — Product Vision (North Star)

- **Version:** 0.9
- **Last updated:** 2026-12-09
- **Owner / sole approver:** the user
- **Status:** Active. Agents MUST read this before proposing any change. Agents MUST NOT edit this file; propose edits instead (see §10).

---

## 1. Problem

The user wants an assistant that can both **discuss** and **do work**, similar to the Bot capability in the Mowen (墨问) desktop app, but without Mowen's bundled business features (notes, CatReader, WeRead, built-in browser, community).

Evidence from the user's last 60 days of work (2026-10-10 → 2026-12-09):

| Pain | Evidence |
|---|---|
| Acceptance and rework dominate | 100 OpenSpec lanes (98 Codex); 52% returned for rework at least once; 137 verification-failure returns; only 12% of 2,091 tasks have an executable verification command |
| Supervising coding agents consumes attention | 55 hand-typed progress asks plus 637 scheduled status checks by the coordinator (counted as owner attention, owner 2026-12-10) |
| Mid-task decisions are relayed by hand | 42 decisions relayed into lanes (15 coordinator notes, 27 answered lane questions); 11 single-use grants |
| Scheduled information work fails silently | 3 silent digest failures: 10-23 finished but not shown, 11-06 cycle never ran (scheduler issue), 11-20 stopped on phone verification |
| Credentials leak into chats | 13 messages carried a credential (API key, auth header, cookie) |

Counts are re-derived reproducibly by `scripts/baseline/` (definitions in `scripts/baseline/DEFINITIONS.md`); the first mining over-counted polls, relays, grants and credential pastes.

## 2. Vision statement

A personal desktop command center where a team of Bots — each with an identity, a role, a model, and memory — discusses problems with the user and with each other, then does the work: information work directly, engineering work by dispatching to local coding agents. Every automatic action is checked against an explicit authorization scope, every result is independently verified, and the user is interrupted only when a decision or a result needs them.

## 3. Target user

One user (the owner). An engineer who:
- works in cmux + herdr with Claude Code, Codex, Antigravity (agy), and omp;
- drives engineering work through OpenSpec changes;
- holds several model subscriptions (ChatGPT, GLM, MiniMax, Google AI Pro);
- runs parallel sessions daily (avg 3, max 7).

## 4. Principles

| ID | Principle | Meaning |
|---|---|---|
| P1 | Minimal human attention | Speak only when a human action is needed or a result is ready. No status polling by the user. |
| P2 | Evidence over claims | "Done" means verified by checks, not reported by an agent. |
| P3 | Explicit scope | Every automatic decision is judged against an explicit, auditable authorization scope. Models judge; they never define scope. |
| P4 | Structured over scraped | Integrate agents through structured protocols; terminals are for human takeover only. |
| P5 | Honest durability | Persist intent before side effects. An unknown outcome never authorizes an automatic retry. |
| P6 | Lean core | Single user, local first, small surface. Reuse proven open-source components behind replaceable interfaces. |
| P7 | Model-agnostic | No hard dependency on one model or provider; re-evaluate when switching. |
| P8 | Quality by mechanism | Humans cannot review agent-written code at volume. Quality is enforced by CI, linters, type checks, tests, and by top-level abstractions: explicit state machines, narrow interfaces, and established design patterns. |
| P9 | Experience above all | Complexity belongs to the system, not the user. Whatever the system can decide, it decides; the user is asked only for what only they can answer. The UI explains itself without verbose text. Motion and interaction meet Apple-level fluidity and polish. |

## 5. v1 scope (signed 2026-12-09)

| ID | Use case | Done looks like |
|---|---|---|
| U1 | Dispatch an OpenSpec change to a local coding agent; supervise, verify, merge, clean up | Change verified against its tasks, merged with approval, lane cleaned, change archived — without the user polling |
| U2 | Relay mid-task decisions and authorizations | Each question reaches the user once, in context; the answer flows back to the right lane |
| U3 | Multi-Bot design discussion that converges into an OpenSpec change | A proposal the user accepts, traceable to the discussion |
| U4 | Second opinions from multiple models | Independent reviews collected and summarized with disagreements visible |
| U5 | Scheduled information flow (research, curation, delivery, visible status) | Delivered on time, or the user is told why not |

## 6. Non-goals (v1)

- Multi-user, teams, or cloud hosting
- Electron (rejected: footprint)
- Grok Build as a dispatch target
- Building our own model gateway or bridging subscriptions
- IM channels (planned after v1; design must not block them)
- Mobile clients
- UI languages other than Simplified Chinese (D-016)
- Mid-turn steering, fork, or rollback of agent sessions

## 7. Decisions

| ID | Date | Decision | Why |
|---|---|---|---|
| D-001 | 2026-12-09 | Desktop app is the v1 entry point; IM follows | User preference; IM must reuse the same core |
| D-002 | 2026-12-09 | Engineering dispatch unit is tiered: OpenSpec change with automated acceptance (main path); free-form tasks return diff and logs for human review | Changes carry acceptance criteria; free tasks do not |
| D-003 | 2026-12-09 | Electron rejected | Footprint |
| D-004 | 2026-12-09 | v1 dispatch targets: Codex, Claude Code, agy, omp. Grok Build excluded | Real CLI not installed; unused in 60 days |
| D-005 | 2026-12-09 | Project runs on the Anthropic 13-step process (docs/process/stages.md) | Keeps acceptance criteria ahead of the build |
| D-006 | 2026-12-09 | Design inputs are first-hand sources. Outputs of feature tests (e.g. the Mowen Bot group test) are not design input. Existing `dispatch:*` skills are transitional, not a design basis | Avoid anchoring on unvetted material |
| D-007 | 2026-12-09 | Progress is expressed as gates and evidence, never as human-team time estimates | Work is done by Claude and agent partners |
| D-008 | 2026-12-09 | Repository documents are written in English | Readability for the user and agents |
| D-009 | 2026-12-09 | The tech-stack and framework ADR (step 04) is decided before the first OpenSpec change; steps 02–04 run in parallel | Specs and tasks depend on the stack; avoid rewriting them |
| D-010 | 2026-12-09 | Target platform: macOS on Apple silicon (arm64) only | User decision; removes cross-platform constraints |
| D-011 | 2026-12-09 | No language preference; choose the stack on evidence and best practice | Agents write the code; quality comes from P8 |
| D-012 | 2026-12-09 | Every UI screen and interaction has a design artifact before it is built; design tool chosen by evaluation (Open Design, Pencil, Figma) | Designs are the owner's main review surface when agents write the code (P8, P9) |
| D-013 | 2026-12-09 | Tech stack: TypeScript core on Bun (compiled, LaunchAgent) + Tauri 2 + React shell; UI motion limited to compositor CSS/WAAPI (ADR 0001) | Spikes S1 (pass) and S2; the transcript is the main surface and behaves the same under every web-based option |
| D-014 | 2026-12-09 | UI component library: HeroUI v3 (React Aria + Tailwind v4); icons via morphicons (bounded JS exception M1-E1) | Owner compared custom components, Ant Design, HeroUI on the same screen; HeroUI felt cleanest and fits ADR 0001 |
| D-015 | 2026-12-09 | Product name: **躬行**; slogan 「书上得来，聊中想透，事上躬行」. English name: **talktalk** until the MVP ships, then renamed to **Kiln** (owner decision 2026-12-09; re-check the Kiln name collisions — Kiln AI, raya-ac/kiln — before the rename). Repo and identifiers keep `talktalk` until then | Owner choice among Claude/codex/agy proposals; from 陆游「纸上得来终觉浅，绝知此事要躬行」, matching the philosophy 「从书中学，和高人聊，在事上练」 |
| D-016 | 2026-12-09 | UI language: Simplified Chinese only; no i18n in v1. Each independent module's empty state carries one line of classical Chinese poetry (`design/system/voice.md`) | Owner decision; multi-language revisited later |

## 8. Candidate directions (not decided — reviewed at steps 03–04)

Each item is a hypothesis with its source. See docs/research/README.md.

- **Bot brain is either an API model or an external agent session** (ACP / Codex app-server / Claude Agent SDK); coding agents can sit in group chats. — Mowen #10
- **Superagent-style intake:** Source → immutable Trigger → code Gate → Ticket + Mandate in one transaction → outbox → one worker session per ticket. — DeepSeek dsh-superagent
- **Auto mode in layers:** explicit Scope → deterministic rules → System One decision models → escalate to an LLM reviewer or the user; "unavailable" means deny. — pi-jev-auto-mode, systemone-demo
- **Code enumerates options; the decision model only picks; the LLM only writes text.** — systemone-demo
- **Agents report through an injected CLI**; terminal output is not delivery. — multica, Raft, Orca
- **Event + projection + receipt + outbox in one transaction.** — T3Code
- **Deterministic group routing**; an uncertain routing decision falls back to the default owner, never drops the message. — multica, Orca; Mowen failure observed
- **Optional reuse:** magpie as a model provider when detected; zvec for hybrid retrieval; herdr for human takeover of live terminals.
- ~~**Tech stack:** Tauri 2 + Rust core is the leading candidate~~ — decided by D-013 (ADR 0001).

## 9. Open questions

- Q1: Which acceptance checks can be automated for changes whose tasks are prose-only (62% of historical tasks)?
- Q2: How are checks that need SIT, a browser, or a human handed to the user as approvals?
- Q3: Does Claude Code read AGENTS.md through CLAUDE.md in this setup? (verify)
- Q4: Which IM channel comes first after v1?

## 10. How this document evolves

1. Only the user approves changes. Agents MUST NOT edit this file; they propose edits in their report or PR.
2. Every approved change bumps the version and appends a Change Log entry: date, what changed, why, evidence.
3. A new insight or a change of direction is recorded as a new decision (D-xxx) that names the decision it supersedes. Superseded rows stay, marked `superseded by D-xxx`.
4. Content moves from §8 to §7 only by an explicit decision.
5. Every OpenSpec proposal MUST cite the section(s) of this document it serves. If a proposal conflicts with this document, update this document first.

## Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-09 | Initial version after step 01 sign-off |
| 0.2 | 2026-12-09 | Added D-009: tech-stack ADR precedes the first OpenSpec change (user decision) |
| 0.3 | 2026-12-09 | Added P8 (quality by mechanism), D-010 (macOS arm64 only), D-011 (no language preference) — user decisions |
| 0.4 | 2026-12-09 | Added P9 (experience above all: system absorbs complexity, self-explanatory UI, Apple-level motion) — user decision |
| 0.5 | 2026-12-09 | Added D-012: design artifacts required before UI build — user decision |
| 0.6 | 2026-12-09 | Added D-013: tech stack accepted (ADR 0001) — user decision |
| 0.7 | 2026-12-09 | Added D-014: HeroUI as UI component library — user decision |
| 0.8 | 2026-12-09 | Added D-015 (name 躬行; English talktalk until MVP, then Kiln) and D-016 (Chinese-only UI, poem empty states) — user decisions |
| 0.9 | 2026-12-10 | §1 evidence replaced with re-derived, reproducible counts (scripts/baseline) — user approved |
