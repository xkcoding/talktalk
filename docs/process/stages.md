# Project process

Adapted from Anthropic, "How Anthropic's engineers turn ideas into AI agents" (2026-12-07):
https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents

This governs **how the talktalk project is run**. It is not a mechanism inside the product.

## Roles

| Role | Who | Responsibility |
|---|---|---|
| Owner | the user | Business owner, domain expert, sole approver of every gate |
| Lead | Claude | Runs the process, guards gates, integrates outputs |
| Partners | Codex, omp, agy, Claude Code, research subagents | Build, research, review |

## Hard rules

- H1. Acceptance criteria are written and locked before the build. Step 06 starts only after step 05 is signed off.
- H2. Evals come from real tasks, not hand-crafted cases.
- H3. Cluster failures before fixing them. Do not patch individual cases.

## Stages and gates

| Step | Name | Output | Exit gate | OpenSpec / repo artifact |
|---|---|---|---|---|
| 01 | Prioritize use cases | Use-case table, v1 scope | Owner sign-off | `docs/product/vision.md` §5 |
| 02 | Discover current state | Current workflow and baseline per v1 use case | Owner confirms baseline | proposal: current state |
| 03 | Design architecture | Triggers, tools, decision points, escalation paths | Reviewed before step 05 | design |
| 04 | Design platform | Runtime, adapters, tech stack, spike results | Tech-stack ADR signed | design, `docs/architecture/adr/` |
| 05 | Design acceptance criteria | Accuracy targets, critical errors, human checkpoints, entitlements, metrics | **Owner sign-off locks the bar** | specs (scenarios), eval criteria |
| 06 | Build prototype | Running prototype | Demo accepted | change apply |
| 07 | Create evals | Frozen eval set, held-out set, graders | One command runs all evals | `evals/` |
| 08 | Hillclimb | Versioned eval results | Meets the step-05 bar | change apply |
| 09 | Set up daily use | Deployed to the owner's machine, smoke test | Smoke test passes | — |
| 10 | Shadow mode | Side-by-side comparison with the current workflow | Owner judges it ready | — |
| 11 | Go-live decision | Decision record with evidence against step 05 | Owner sign-off | — |
| 12 | Roll out | Switch per use-case type; rollback trigger defined | Ongoing | — |
| 13 | Maintain | Regression evals on every model or agent-CLI upgrade | Ongoing | — |

## Progress

| Step | Status | Signed | Notes |
|---|---|---|---|
| 01 | Done | 2026-12-09 | v1 = U1–U5; Grok Build excluded |
| 02 | In progress | | Runs in parallel with 03–04 (D-009) |
| 04 | Tech-stack, design and dev-conventions ADRs signed | 2026-12-09 | ADR 0001 accepted (option A). ADR 0002 accepted (HeroUI, warm-coral, balanced radius; G5 added). ADR 0003 accepted (dev conventions, gates, CI). Remaining: repo skeleton and gates in place, spike S3 (core packaging), CI live once the repo has a remote |
