<!-- ADR 0003 §2.9. "Tests pass" alone is not evidence; paste real output. -->

## Change

- OpenSpec change id: `<change-id>` (or `n/a` for docs/process-only changes, with a reason)
- Stage (docs/process/stages.md): <!-- e.g. 05 acceptance criteria / 06 build -->
- Serves (docs/product/vision.md): <!-- section(s) -->

## Verification

Commands run and their **actual output** (trimmed to the summary table where long):

```text
$ bun run check:fast
<paste output>
```

```text
$ bun run check   # or link to the CI run
<paste output or CI link>
```

## Regression proof (fixes only)

A fix ships with a test that fails without it. Quote the failure on the pre-fix code:

```text
<paste the red run on the merge base>
```

## UI changes

Visual before/after report (screenshots or the report link). Not a gate; for the owner's eyes.

## Agent

- Model and harness: <!-- e.g. Claude Opus 5.5 / Claude Code; Codex gpt-x / codex CLI -->
- Proposed rule changes (AGENTS.md §7): <!-- or "none" -->
