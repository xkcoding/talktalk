# @talktalk/shell

Desktop shell: Tauri 2 (`src-tauri/`) + React 19 + Vite 8 + Tailwind v4 (ADR 0001).

Skeleton only. It renders an empty root component; no product UI exists before step 05
(AGENTS.md R1).

- The shell reaches the core only through `@talktalk/protocol` (ADR 0003 §2.1); this is enforced by
  dependency-cruiser (`bun run deps:check`).
- UI motion follows ADR 0001 M1–M5; the `talktalk/no-js-animation` lint rule enforces it.
- `src-tauri/` is a member of the root Cargo workspace (`/Cargo.toml`).

Commands (from the repo root): `bun --cwd=apps/shell run dev`, `bun --cwd=apps/shell run build`,
`cargo build -p talktalk-shell`.
