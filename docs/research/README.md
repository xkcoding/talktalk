# Research index

First-hand research done for talktalk. Each entry: what it is, the takeaways we may use, and what to avoid.
Takeaways are inputs for steps 03–04, not decisions. Decisions live in `docs/product/vision.md` §7.

All entries researched on 2026-12-09 from source code (shallow clone, read-only) or official docs unless noted.

## Reference products

### Mowen (墨问) desktop app 0.8–0.9 — reverse-engineered, closed source
- Bot = name + role prompt + model + per-bot command allowlist; memory and skills are chosen at runtime.
- Delegation: one level, ≤4 per task, 600 s execution budget, persisted before execution; approvals bubble to the delegating chat.
- Group chat: an LLM call routes speakers; moderated mode = opening → rounds (≤3) → closing.
- Observed failures: the routing call silently swallowed a request; the host could not see prior history; a model without a context length failed in groups.
- 0.9 integrates Antigravity via ACP v1 (`agy acp`, stdio JSON-RPC): per-Bot ACP session and working dir, modes forwarded as declared, `session/request_permission` rendered as approval cards, offline mock ACP server for regression tests. Source: author's column #10, https://note.mowen.cn/detail/cfWscLoOwGXbwZgpatHa6

### Anthropic FDE playbook
- 5 phases, 13 steps; acceptance criteria locked before build; evals from production snapshots; cluster failures before patching. Adopted as our project process (`docs/process/stages.md`).

## Open-source projects

| Project | Use | Avoid |
|---|---|---|
| herdrdev/herdr (Apache-2.0) | Terminal hosting and human takeover; layered state sources with seq; snapshot + invalidation event recovery | Screen text as results; idle/blocked as approval; unauthenticated socket |
| pingdotgg/t3code (MIT) | Driver/instance/adapter split with capability flags; Codex app-server, Claude Agent SDK, ACP; one transaction for event + projection + receipt + outbox; durable approval requests; "never emulate missing permission modes" | 10k–19k-line core files; steering/fork/rollback in v1 |
| multica-ai/multica (Apache-2.0 + conditions) | Minimal `Execute → stream + Result` backend contract; agents write back through a CLI with a task token; explicit-@ routing; IM `Channel` + capability bitmask + inbound dedup | No automated acceptance; agents run with full access |
| botiverse/raft-source (FSL, design only) | Declarative runtime lifecycle contract (persistent vs per-turn, steerable or not); CLI as the agent's only voice; WeChat bridge with outbox, dedup, lease; Action Cards | Wake-every-agent routing; all runtimes full access |
| stablyai/orca (MIT) | Structured adapters + PTY fallback; Task/Dispatch with double-ID completion, generation fencing, circuit breaker; honest dispatch outcomes (unknown never resends); SOUL.md + MEMORY.md | Default full access; worker self-reported success; scale |
| yetone/magpie (MIT) | Local LLM gateway on 127.0.0.1:3425 discoverable via `GET /api/hello`; usable as an optional model provider | Subscription bridging (ToS risk); do not build our own gateway |
| deepseek-ai/dsh-superagent-prototype (MIT) | Source → Trigger → Gate → Ticket + Mandate → outbox; router plans nothing; Attention (one question, routed back); observe mode; completion by external fact | DSH runtime dependency; no independent acceptance |
| neutree-ai/agent-platform (Apache-2.0) | Unified event model over Agent SDK / ACP adapters; propose → approve → apply by ID with CAS; memory types + MEMORY.md index + scheduled Reflect; dead-letter → tell the user; CI fails when generated skills drift | k8s / multi-tenant weight; container-only authorization |
| Yuyz0112/systemone-demo | "Code enumerates options, the decision model picks, the LLM only writes text"; speculative parallel questions; per-decision probability traces; eval per model | Agents without side-effect constraints click real actions |
| jomatsu/pi-jev-auto-mode | Auto mode: deterministic layer first, then parallel "safe-state" predicates with two-sided thresholds (hazard vs soft); unavailable ⇒ deny; intent only from human messages; never sends file contents | Calibration from a tiny fixture set |
| alibaba/zvec (Apache-2.0) | In-process vector DB with dense + sparse vectors, full-text, hybrid queries; Python / Node / Rust / Java bindings | Not yet benchmarked by us |

## System One decision models

- Typed questions (predicate / choice / score) → calibrated probabilities, no text, ~40–500 ms.
- Providers: TypeSafe Jev (US-hosted), Cloudflare Clef (open weights, Apache-2.0, self-hostable), Google Gemini Decision 1 (free tier used for training), Perplexity, AWS Strands (local, experimental).
- Calibration holds at population level only; tune thresholds on our own data and recalibrate per provider.

## Agent instruction files (for this repo)

- All of Claude Code, Codex, agy, omp, and Grok Build read the root `AGENTS.md`. Codex, agy, and omp do not discover nested files, so gates and invariants stay in the root file.
- OpenSpec `context` / `rules` / lifecycle are guidance, not enforcement. Enforcement comes from agent hooks sharing one guard script, git hooks, and CI.
- Trend: short root docs, rules turned into checks, lessons promoted after repeated sightings.

## User work-history mining (2026-10-10 → 2026-12-09)

- Sources: 34 Claude Code sessions, ~70 hand-written requests to other agents, ~1,900 commits in 12 repos, 133 OpenSpec changes.
- Produced the use-case table behind `docs/product/vision.md` §5 and the evidence in §1.

## Tech stack (2026-12-09)

- **Agent integration:** TypeScript is the only core language with first-party libraries for all four agents (ACP SDK, `codex app-server generate-ts`, Claude Agent SDK). Rust has the official ACP crate (frequent breaking majors), Codex via generated schema types, Claude only via `--permission-prompt-tool` MCP, the undocumented control protocol, or a Node sidecar. All serious clients keep per-agent dialect code.
- **Shell:** Tauri ≈5 MB bundle; a compiled Bun core adds ≈89 MB disk, ≈11 MB idle RSS (measured). Tauri kills sidecar children on quit → run the core as a LaunchAgent via SMAppService.
- **Motion:** WKWebView caps `requestAnimationFrame` near 60 fps with no public opt-out (WebKit bug 294338); native scroll and compositor-only animations may reach 120 Hz (unverified). Reference apps that feel smooth are Electron/Chromium.
- **UI components:** reference apps converge on React + Tailwind + shadcn on Base UI/Radix, Shiki, cmdk, sonner, TanStack Virtual, @pierre/diffs or CodeMirror/Monaco; none uses an agent chat kit. assistant-ui (ACP adapter, approval gates) and Vercel AI Elements are the best kits to borrow from. Native SwiftUI lacks a mature diff viewer and proven streaming Markdown.
- Decision record: `docs/architecture/adr/0001-tech-stack.md`.

## Design tooling and UI component sources (2026-12-09)

- **Design tools:** Open Design (local-first, HTML/CSS artifacts, `design/` registered in place) chosen as workbench; Pencil rejected (no motion model, unclear format); Figma kept as a motion-choreography fallback only.
- **Ant Design X 2.10 (MIT):** strong AI component taxonomy (RICH paradigm: Bubble, Conversations, Sender, Attachments, Think, ThoughtChain, Actions, Sources) but requires antd 6, runtime CSS-in-JS, and an enterprise look → interaction reference only.
- **Consumer AI UI kits:** Vercel AI Elements deprecated (Nov 2026) in favor of shadcn/ui first-party AI primitives (Base UI, no motion dependency). assistant-ui has the widest agent component set (approval, permission, plan, subagents). coss ui chat (Base UI) covers human-chat patterns. Kokonut UI has the most consumer polish but is motion-heavy. Lobe UI uses runtime CSS-in-JS. Visual character must come from our own tokens, not from a kit.
- **morphicons 2.0.2 (MIT):** universal SVG icon morphing with springs; animates via requestAnimationFrame (JS-driven) → bounded exception proposed in ADR 0002.
- Screenshots: `design/references/ui-kits/`. Decision record: `docs/architecture/adr/0002-design-workflow.md`.
- **Library prototypes (same conversation screen, `design/prototypes/`):** Ant Design 6 + X — 1.7 MB JS (571 kB gzip), ~232 kB runtime CSS-in-JS, trace/list not keyboard-operable; HeroUI 3.2.8 — 980 kB JS (304 kB gzip), static CSS, React Aria semantics, no chat components (built from general parts). Owner chose HeroUI (vision D-014).
- **Dev tooling, CI, and testing (2026-12-09):** `dev-tooling-and-testing.md` — 20+ repos (TS/Bun agent apps, Tauri 2 apps, codex/zed/ACP/Temporal tests, neutree-ai/ui); oxlint/oxfmt, TS 7, Bun workspaces, lefthook, changed-scope gates, ratchets, fake agents and replay transcripts, isolation guards; Tauri sidecar signing finding. Input for ADR 0003.
- **Typography and states (2026-12-09):** specs live in `design/system/typography.md` (measured in WebKit 27.2) and `design/system/states.md` (Apple HIG, NN/g, Carbon, Primer, Fluent, Atlassian, Polaris, HAX, PAIR, AI SDK, assistant-ui).
