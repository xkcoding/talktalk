# Proposed rule change: AGENTS.md §5 "Verify"

- **Status:** proposed, waiting for the owner's decision (AGENTS.md §7; agents may not edit AGENTS.md, N4)
- **Why:** ADR 0003 §2.9 asks for this text once the gate commands exist. They now exist:
  `scripts/gate` (`bun run check:fast`) and `scripts/check` (`bun run check`), see `docs/dev/README.md`.

## Current text

```markdown
## 5. Verify

- Now (no product code yet): `openspec validate --all --strict`
- After the tech-stack ADR (step 04): add iterate / delivery-gate / CI commands here.
```

## Proposed replacement

```markdown
## 5. Verify

- R9. Before reporting done: run `bun run check:fast` and paste its summary table. A red gate is not
  done (R6). Never bypass git hooks (`--no-verify`, `LEFTHOOK=0`).
- R10. CI runs `bun run check` (everything: lint, types, tests, knip, typos, gitleaks, boundaries,
  ratchets, `openspec validate --all --strict`, Rust gates, design gates). Run it before a merge.
- R11. A fix ships with a test that fails without it; quote the failure in the PR.
- Setup, test rules, project lint rules and ratchets: `docs/dev/README.md`.
```

## Notes for the owner

- R9–R11 continue the existing numbering (R8 is the last rule in §3).
- The agent hooks (`.claude/settings.json`, `.codex/hooks.json`, `.agents/hooks.json`,
  `.omp/hooks/`) already run `check:fast` at turn end; this text makes the expectation explicit for
  agents without hooks and for CI-only runs.
- §1 "Read first" could gain a row: "change tooling, tests, hooks or CI → `docs/dev/README.md`,
  ADR 0003".
