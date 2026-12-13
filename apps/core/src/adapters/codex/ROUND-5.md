# Fifth cross-review evidence — 2026-12-12

F3 is fixed in b55ea6d: the actual C7 journal stores MCP/hooks/skills discovery counts and
predicate flags only. Full URLs (including unregistered path secrets), names, commands,
paths, descriptions, diagnostics and extension metadata are discarded. A bounded one-shot
cache delivers minimal live isolation evidence; page cursors stay in memory and are also
removed from outgoing journal copies. Lost or mismatched evidence returns an error.
The production isolation predicates still reject active/nonempty/malformed results.

Red-first assertion against the pre-fix C7 bridge (exit 1, quoted in the fix commit):

```text
error: expect(received).not.toContain(expected)
Expected to not contain: "synthetic-private-discovery-path"
```

The journal contained the synthetic marker in httpUrl, hook/skill extension metadata and
the page cursor. Final focused repeats: 220 pass, 0 fail (exit 0; seed 1507410496).
The regression also verifies real C7 outgoing bytes retain the cursor while the journal
does not, successful two-page production isolation, refusal predicates and fail-closed
summary replay/mismatch/capacity loss. Typecheck and targeted lint exit 0.

F1/F2/F5-F7 are documented in 71d2d33: one explicit Codex-owned state approval includes
persistent owner history and in-process tool/model disclosure; untrusted auto-run read-only
commands may expose output before a strict contract failure. Preconditions cover denying
Keychain dialogs, no required upstream proxy, default OpenAI provider/base URL and empty
owner skills. The first approved 0.177.3 run also re-measures the -c recipe.

F4 is a disclosed C7 limitation, not a C8 fix: /dev/ttys[0-9]+ still permits owner terminals.
The lead owns narrowing it; after integration, regenerate the profile and attestation and
review the new hashes. The current profile hash honestly retains that limitation.

RUN-ATTESTATION.json was regenerated and `run-plan.ts --check` exits 0 for all 133 runtime
files, the installed executable and profile. No native contract, Codex invocation, download,
push, merge or pull request occurred this round. Task 4.2 remains unchecked.

Follow-up 8dc3394 prevents minimization from manufacturing a valid response from malformed
method+result or error+result envelopes. Both new red assertions expected undefined but received
`{ kind: "response", id: 1, result: { data: [], nextCursor: null } }`; both pass after rejection
before projection. The failure is quoted in that commit.

## Verification history for this review

The following failures are preserved for context. The [final 10.3 results](GATES.md)
supersede this snapshot. The lead also [verified native acceptance](REAL-CONTRACT.md)
in supervised run 20261213-8.

- Final adapter repeats: `bun test adapters/codex --rerun-each 10`, exit 0, 4680 pass,
  0 fail, seed 2754193122 (142.33 s).
- `openspec validate --all --strict`: exit 0, 18 passed.
- `committed --config committed.toml origin/main..HEAD`: exit 0.
- `bun apps/core/src/adapters/codex/run-plan.ts --check`: exit 0.
- Two full checks completed all 17 non-test steps, including design and Rust, but their
  long-running test subprocesses were terminated; both check commands exited 1 (test step
  durations 669.3 s and 683.9 s). These are not passing full-gate results.
- A full diagnostic test run exposed two unchanged testkit roots.test.ts failures:
  `touchMany` expected process exit 0 but received null after the existing 30-second bound.
  That diagnostic was stopped after the failures (exit 143). A separate post-cleanup run
  of roots.test.ts exited 1: 11 pass, 2 fail (seed 3545029616), with the same assertions.
- C7 stop-all.test.ts passed independently: exit 0, 7 pass, seed 2995049950; the full-run
  delay is not claimed to be a confirmed C7 production defect.

The disk reported 100% usage with 2.3 GB available during diagnosis; removing only this
round's unused partial registry and Rust target caches recovered several GB, but the disk
remained at 99% and the roots tests still failed. The owner will free space outside this
worktree while other verification continues. No outside cleanup or timeout change is made.
Task 10.3 remains unchecked until final repository gates complete successfully.

Serial Rust verification subsequently passed: `bun run check --group=rust`, exit 0,
309.3 s, all fmt/clippy/nextest/deny/shear checks enabled. It used adapter-local CARGO_HOME
and CARGO_TARGET_DIR, CARGO_NET_OFFLINE=true, RUSTUP_AUTO_INSTALL=0, and
CARGO_PROFILE_DEV_DEBUG=0 / CARGO_PROFILE_TEST_DEBUG=0 to omit debug symbols; no assertions,
optimizations, checks or timeout bounds were changed. Local offline caches remain for the
continuation, so the final full run need not compile Rust concurrently with filesystem tests.

No successful `bun run check:fast` is claimed for this round. The full and fast repository
gates must be rerun after the environment is ready; task 10.3 stays unchecked. The owner
answered that they will free space outside this checkout and asked other verification to
continue; all other checks above are now complete. No outside cleanup was performed.
The installed test runtime reports Bun 1.4.4 (project pin is 1.4.5); no runtime download or
upgrade was performed. Disk pressure and runtime differences are environmental observations,
not a proven attribution of the filesystem timeouts to a production code defect.
