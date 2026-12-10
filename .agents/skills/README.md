# Vendored agent skills

`openspec-apply-change/SKILL.md` is a verbatim copy of the skill that `openspec init --tools codex`
(OpenSpec 2.3.0, MIT) installs globally in `~/.agents/skills/`. OpenSpec 2.x no longer offers a
project scope, but agent lanes dispatched with `dispatch:agy` load skills only from the repository's
`.agents/skills/` (verified for agy; Codex also reads the global copy). Keeping a pinned copy here
makes every lane apply changes with the same instructions.

Refresh after an OpenSpec upgrade:

```sh
cp ~/.agents/skills/openspec-apply-change/SKILL.md .agents/skills/openspec-apply-change/SKILL.md
```

Agent-facing files are trust configuration (docs/security.md S5): changes here need the owner's review.
