# Installed 0.177.3 schema verification — 2026-12-12

Owner authorized only `app-server generate-ts --experimental --out <output>` on the installed
`/opt/homebrew/bin/codex`; no --version, inventory, agent, login, network fetch or download ran.
Realpath: `/opt/homebrew/Caskroom/codex/0.177.3/bin/codex`.
Executable SHA-256: `cc8389183181e651fcab5c92413918be51dfaf8fda5b03fb610dd52546fff377`.
Version evidence is the owner's declaration and installation path, not an executed version probe.
The manifest includes the full length-framed generated file fingerprint; raw bytes remain unformatted.

Exact validation command (exit 0, 998 files, zero drift):

```sh
bun apps/core/src/adapters/codex/check-drift.ts --check --binary /opt/homebrew/bin/codex --generation-only
```

This mode verifies the manifest binary digest before generation, uses the declared pin, and executes
only `app-server generate-ts --experimental --out <adapter>/node_modules/.schema-check-*/generated`.
HOME, TMPDIR and cwd are the same fresh adapter-local scratch directory; PATH=/usr/bin:/bin.
The directory is removed in finally. It does not weaken the normal runtime executable/initialize gate.

Negative control: added `generated/DriftNegativeControl.ts`, recomputed the temporary expected
manifest fingerprint, ran the exact command again (exit 1, `deleted: 1`, `schema_drift`), then restored
both the complete generated tree and manifest. No tracked drift remains.

Offline schema/driver/isolation repeats: 870 pass, 0 fail (exit 0; r5-pin-repeat.log).
Red-first pin assertion: `Error message: "schema_version_mismatch"` for the owner-installed pin.
MCP discovery regression: `Expected: false; Received: true` before rejecting toolsError.
CI wiring remains C16-owned; the owner accepted this local regeneration for task 1.3.
Native 0.177.3 behavior and recorded fixtures remain UNRUN in 4.2; all renamed fixtures are
explicitly synthetic, carried forward only where the generated wire contracts remain compatible.
