# Fourth cross-review evidence — 2026-12-11

R4-1 is fixed in `6e49d8e`: unsupported requests still receive an arrival-bounded rejection,
while their lifecycle error follows earlier journal frames. Transport close and host stop do
not wait for persistence; projection shutdown does. The production runtime regression holds
the turn/completed store commit, delivers the unknown request, verifies the response/host stop
within one injected second, and then verifies turn.completed precedes session.error exactly once.

Pre-fix assertions, quoted in the fix commit:

- Production turn completion index: `Expected: >= 0; Received: -1`.
- Corrected R3-1 journal ordering: `Expected: > 4; Received: 2`.

Production transport onError was another early-close path and now queues projection shutdown.
EOF/exit use the same barrier; recovery tests await projection completion while retaining their
original closed/unknown terminal expectations. No prior commits were amended or rebased.

`ed9ced8` adds explicit task 4.2 checks for notification occurrence and fields (R4-2), ordering
against positive turn/start write evidence/receipt (R4-3), and empty lane-cwd skills under the
exact -c recipe (R4-4). Current full real settings notices fail closed by design; non-empty
startup skills refuse readiness. These remain native compatibility risks, not passed observations.

## Verification

| Command                                                                                                               | Exit | Result                             |
| --------------------------------------------------------------------------------------------------------------------- | ---- | ---------------------------------- |
| `bun test adapters/codex --rerun-each 10`                                                                             | 0    | 4310 pass, 0 fail; seed 128060416  |
| `bun test apps/core/src/adapters/codex packages/protocol/test/invariant-registry.test.ts --randomize --rerun-each 10` | 0    | 4320 pass, 0 fail; seed 2024383535 |
| `bun run typecheck`                                                                                                   | 0    | 6 projects                         |
| `openspec validate --all --strict`                                                                                    | 0    | 17 passed, 0 failed                |

Tasks 1.3 (integration-owned manual CI/pin check) and 4.2 (native acceptance after C7 and fresh
owner authorization) stay unchecked. No Codex executable was downloaded or executed this round.
No push, merge or pull request was performed. The design dependencies installed under the owner's
previous explicit authorization remain available for the full design:verify gate.

## Repository gates

`bun run check:fast`: exit 0.

| step                  | status | time  | note                                                                             |
| --------------------- | ------ | ----- | -------------------------------------------------------------------------------- |
| format                | PASS   | 0.4s  | 1242 changed file(s)                                                             |
| lint                  | PASS   | 4.5s  | lint config changed: whole repo                                                  |
| css-motion            | SKIP   | 0.0s  | no changed CSS                                                                   |
| typecheck             | PASS   | 2.0s  | 6 project(s)                                                                     |
| tests                 | PASS   | 60.1s | talktalk, @talktalk/core, @talktalk/shell, @talktalk/protocol, @talktalk/testkit |
| tests --rerun-each 10 | PASS   | 10.4s | 32 new/changed test file(s)                                                      |

check:fast: all green
