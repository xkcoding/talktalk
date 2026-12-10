# @talktalk/protocol

Shared message schemas and state enums between `apps/core` and `apps/shell` (ADR 0003 §2.1).

Skeleton only: `src/index.ts` exports nothing yet (AGENTS.md R1).

- It will own the **state enums mirrored by `design/system/status.json`** (ADR 0002 G5): the
  protocol types are the single source of truth, the design file is checked against them.
- The shell may import the core's contracts **only** through this package; dependency-cruiser
  enforces it (`bun run deps:check`).
- `invariants.json` is the invariant registry (`INV-<AREA>-NNN`). A meta-test
  (`test/invariant-registry.test.ts`) fails when a registered invariant has no test, or a test
  names an unregistered invariant.
