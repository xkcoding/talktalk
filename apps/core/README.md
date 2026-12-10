# @talktalk/core

Headless core: TypeScript on Bun, compiled to a single binary and registered as a LaunchAgent
(ADR 0001 §4).

Skeleton only: `src/main.ts` is an empty entry point (AGENTS.md R1).

- The core never imports the shell (`apps/shell`); dependency-cruiser enforces it.
- Literal paths into other apps' or agents' data directories are allowed only under
  `src/adapters/` (rule `talktalk/no-foreign-data-paths`, AGENTS.md N1).
- Tests run under the isolation preload from `@talktalk/testkit` (ADR 0003 §2.4).

Build: `bun --cwd=apps/core run build` (writes `apps/core/dist/talktalk-core`).
