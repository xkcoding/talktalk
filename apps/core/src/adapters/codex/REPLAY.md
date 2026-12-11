# Replay acceptance matrix

The design matrix expands to 73 separately named variants. Each has a synthetic, pinned NDJSON
input and expectation pair under `fixtures/codex-matrix-*-0.173.0*.ndjson`. Headers bind the fixture
to the captured schema fingerprint; none is presented as a real-Codex recording.

| Family                | Required variants                                                                                                   | Passed    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------- | --------- |
| initialize            | success, error, pre-init refusal, bidirectional zero, typed IDs                                                     | 5/5       |
| lifecycle             | success, failed, interrupted, open item, deltas, duplicate offset, busy                                             | 7/7       |
| command               | accept, decline, S4 decline, two IDs, missing item, unavailable accept                                              | 6/6       |
| file                  | accept, decline, grant root, completed, failed, declined                                                            | 6/6       |
| resolution            | answered, cleared, queued-clear, unknown, duplicate                                                                 | 5/5       |
| network               | known, different port, missing port, multiple released requests                                                     | 4/4       |
| permissions/questions | subset/turn, forbidden session, IDs, ignored timer, late answer                                                     | 5/5       |
| interrupt             | pending, survivor, cleanup failure/kill, queued race, RPC only, EOF                                                 | 6/6       |
| resume/recovery       | fresh epoch, mismatch, historical unknown, live catch-up                                                            | 4/4       |
| isolation             | user/project/plugin, hooks, pages, tools/info, stdio/http, unknown transport, query error, hook, elicitation, login | 14/14     |
| failure/drift         | unknown request/notification, malformed/oversized, EOF/exit, add/change/delete, version, missing fixture            | 11/11     |
| **Total**             |                                                                                                                     | **73/73** |

`replay.test.ts` loads every named pair without a recording fallback, executes its inputs through
adapter components, and compares projected events/state or outbound bytes with independent expected
JSON. Every variant checks zero forbidden outbound methods/decisions. Port-oriented isolation and
drift fixtures supply synthetic inventory/RPC/generator input; they do not simulate actual sandbox
execution. Synthetic zero-time control records mark explicit caller operations (or EOF in the loss
family); they do not turn an agent's `autoResolutionMs` into an answer. Redelivery retains the same
journal offset. Session setup uses the existing pure recovery harness and virtual scheduler.

The task command additionally runs `protocol-guard.test.ts` and `record.test.ts`: 920/920 randomized
executions passed (92 cases repeated ten times, seed 3060044587). This comprises 73 matrix cases,
one header/completeness check, seven unknown-protocol cases and eleven recording cases. Forbidden
outbound writes: zero. The initializer, policies and wire decoder have their additional existing
focused tests; those do not enlarge this matrix's denominator.

## Protocol containment

The composed session requires a `CodexProtocolGuard`. The owning host supplies a current durable
`EffectContext` for an unsupported request; the adapter never invents one. It emits `session.error`
and sends only the original typed ID with `-32601`. A write that cannot finish within 1000 injected
milliseconds closes the transport; missing context fails immediately. No allow decision or raw
unknown method/payload enters diagnostics. Unknown notifications emit at most 64 fixed diagnostic
codes, then are ignored while all journal/checkpoint cursors still advance. Isolation observation
runs first, so an unimplemented notification cannot hide hook/MCP activity.

Negative controls: changing the bound to 1001 ms failed with `Expected: true; Received: false` at
1000 ms; skipping unknown-notification cursor advancement failed with `Expected: 3; Received: 2`.
Both mutations were restored. Journal input is size-bounded before JSON parsing and rejected frames
cannot reach the projection after transport closure.

## Recording boundary

`recordCapture` requires explicit owner authorization, real-agent opt-in, no CI, a credential-safe
injected scanner, exact pin/fingerprint metadata, valid envelopes and a bounded capture. It scans
both files before calling an injected atomic, create-only pair sink. There is no identity/decision
normalization, automatic overwrite, private-history lookup or raw-exception logging. The owning
runner must provide the confined sink and production scanner; test scanners are synthetic and do
not establish credential safety for a real capture. Rejected authorization, absent/unsafe scanners,
secret-bearing wire/events, unsafe names and mismatched pins all leave the sink untouched.

The runtime guard and recording checks are offline evidence only. Native schema regeneration,
S4 results, and task 4.2's actual command execution and post-resume confinement remain separate gates.

Cross-review re-verification, 2026-12-11: 73/73 matrix variants and 920/920 executions
passed after correcting refused-answer expectations, interrupted open items/kill counts,
message chunk buffering and fatal resume mismatch evidence. The matrix still reports zero
forbidden writes. Final repository gates are recorded separately in `CROSS-REVIEW.md`.

Second-review re-verification (2026-12-11): all 73 matrix variants remain present and pass
with zero forbidden writes. The corrected lifecycle fixtures now expose the driver's actual
coverage gaps. Replay/protocol/record checks passed 920/920 repeated executions, exit 0.
The full second-review gate evidence is recorded in `ROUND-2.md`.
