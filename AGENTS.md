# AGENTS.md — talktalk

talktalk is a personal desktop app (macOS first, IM later) where a team of Bots discusses with the user and does the work; engineering work is dispatched to local coding agents and accepted through OpenSpec changes.

The key words MUST, MUST NOT, SHOULD, and MAY are used as in RFC 2119.

## 1. Read first

| Before you... | Read |
|---|---|
| do anything | `docs/product/vision.md` (direction), `docs/agents/LESSONS.md` (known traps) |
| change process, stages, or gates | `docs/process/stages.md` |
| touch credentials, data directories, network, or third-party code | `docs/security.md` |
| write an OpenSpec artifact | `openspec/config.yaml` |
| rely on prior research | `docs/research/README.md` |
| choose libraries, write UI motion, or touch the core runtime | `docs/architecture/adr/0001-tech-stack.md` |
| change tooling, tests, hooks, or CI | `docs/dev/README.md`, `docs/architecture/adr/0003-dev-conventions-and-ci.md` |

## 2. Current stage: 02–04 in parallel — discovery, architecture, tech-stack ADR

- R0. Tech stack is fixed by `docs/architecture/adr/0001-tech-stack.md`, including the binding motion conventions M1–M5. Do not introduce other languages, frameworks, or JS-driven animation without a new ADR.
- R1. You MUST NOT write product code before step 05 (acceptance criteria) is signed off by the user. Docs, research, and spikes are allowed; spikes live in `spikes/` and their conclusions go into a design doc.
- R2. Advancing to the next stage requires the user's sign-off, recorded in `docs/process/stages.md`.

## 3. How we work

- R3. No feature code without an OpenSpec change (propose → apply → archive).
- R4. Every OpenSpec proposal MUST cite the section(s) of `docs/product/vision.md` it serves.
- R5. Every task in `tasks.md` MUST have an executable verification command, or be marked `manual:` with what a human must check.
- R6. "Done" means verified. Never report completion based on your own assessment alone.
- R7. Express progress as gates and evidence. MUST NOT estimate in human-team time.
- R8. Base design on first-hand sources (source code, official docs). Outputs of feature tests are not design input.

## 4. Never do

- N1. Read or write other apps' or agents' data (`~/Library/Application Support/<other app>`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.omp`) unless a task explicitly authorizes read-only access.
- N2. Put credentials in chat, commits, or logs. Credentials live in the macOS Keychain. If you find a leak, stop and report it.
- N3. Push, force-push, merge, or delete branches or worktrees unless the user asks in the current turn.
- N4. Edit governance files: this file, `CLAUDE.md`, `docs/product/vision.md`, `docs/process/`, `docs/security.md`, `openspec/config.yaml`. Propose changes instead (§7).
- N5. Run scripts downloaded from the network. Clone third-party code into a fresh temporary directory and analyze it read-only.

## 5. Verify

- R9. Before reporting done: run `bun run check:fast` and paste its summary table. A red gate is not
  done (R6). Never bypass git hooks (`--no-verify`, `LEFTHOOK=0`).
- R10. CI runs `bun run check` (everything: lint, types, tests, knip, typos, gitleaks, boundaries,
  ratchets, `openspec validate --all --strict`, Rust gates, design gates). Run it before a merge.
- R11. A fix ships with a test that fails without it; quote the failure in the PR.
- Setup, test rules, project lint rules and ratchets: `docs/dev/README.md`.

## 6. Commits and PRs

- Work on a feature branch. One logical change per commit. Conventional Commits.
- A PR description MUST include: the OpenSpec change id, the current stage, verification evidence (commands and results), and any proposed rule changes.

## 7. Maintaining these rules

- If a rule is missing or wrong, write a "Proposed rule change" in your report or PR. The user decides.
- You MAY append a candidate entry to `docs/agents/LESSONS.md`. It is the only governance file agents may write to.
