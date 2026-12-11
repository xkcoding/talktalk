# Tasks

All tests run under the isolation preload (ADR 0003 §2.4); `authz/` is sans-IO except template persistence, so most tests are units and fast-check properties. Tests are colocated as `*.test.ts` under `apps/core/src/authz/` and name their invariant id in the test title.

## 0. Prerequisites

- [x] 0.1 Confirm `protocol` exports action kinds, reasons, tiers including `trust_config`, decision outcomes, and registers INV-AUTHZ-001..004 and INV-AUTHZ-007..011; verify with `bun test packages/protocol` and `grep -E 'INV-AUTHZ-0(0[1-4]|0[7-9]|1[01])' packages/protocol/invariants.json`.

## 1. Mandates and templates

- [x] 1.1 Implement the mandate model, bounds (`externalEffects` empty, `maxFixRounds ≤ 2`, intent) and `instantiateMandate` in `apps/core/src/authz/mandate/`; verify with `bun test apps/core/src/authz/mandate` (INV-AUTHZ-011 table: 3 fix rounds rejected, external effect rejected; inferred intent authorizes nothing).
- [x] 1.2 Implement owner-only widening with version CAS and audit rows; verify with `bun test apps/core/src/authz/mandate --test-name-pattern "INV-AUTHZ-003"` (agent/Bot/tt/code actors rejected and audited; owner grant bumps version once).
- [x] 1.3 Integration on a real SQLite file: task + mandate in one transaction with a fault injected between the inserts, and refusal of an effect for a subject without a mandate; verify with `bun test apps/core/src/authz/mandate --test-name-pattern "same transaction"`.
- [ ] 1.4 Implement versioned templates per (repo, kind) with save-time validation (interpreters in prefix allowlist rejected, credential refs need a tier-3 owner confirmation) and the "no template → hold for owner" result; verify with `bun test apps/core/src/authz/templates`.

## 2. Normalizer and digest

- [x] 2.1 Implement the argv-first normalizer with the POSIX-subset tokenizer, compound-command fallback to `sh -c`, canonical paths and network destinations in `apps/core/src/authz/normalize/`; verify with `bun test apps/core/src/authz/normalize` (table-driven: plain argv, quotes, symlink escape, `..` escape, unterminated quote → classification error, `networkApprovalContext` → `network`).
- [x] 2.2 Implement content digests for scripts, `package.json` scripts, Makefile/justfile recipes and worktree programs; verify with `bun test apps/core/src/authz/normalize --test-name-pattern "digest"` (changed script changes digest; unresolvable runner → null digest).

## 3. Classifier and hard list

- [x] 3.1 Implement the rule table (ids, matchers, reasons, `ruleSetVersion`) and the classifier with tier mapping in `apps/core/src/authz/rules/`; verify with `bun test apps/core/src/authz/rules` (every rule has a positive and a negative fixture row; the test fails if a rule lacks either).
- [ ] 3.2 manual: the owner reviews the rule table (hard list, interpreter list, hard-deny rules) in the PR and confirms it matches `docs/security.md` S5 and overview §2.7.

## 4. Pipeline and grants

- [x] 4.1 Implement `decide()` with the D1 order, options, grant preview, decider and rule-set version in `apps/core/src/authz/pipeline/`; verify with `bun test apps/core/src/authz/pipeline` (exact match allowed; different argument asks; prefix allowlist; deny rule; S5 overrides deny and grants).
- [x] 4.2 Property tests: random actions with any S5 reason never yield allow; tier 3 never offers `allow_for_task`; interpreter actions never match by prefix and never match a grant with a different digest; same input yields the same decision; verify with `bun test apps/core/src/authz/pipeline --test-name-pattern "INV-AUTHZ-001|INV-AUTHZ-002|INV-AUTHZ-009"`.
- [ ] 4.3 Fault tests: classifier exception, unknown kind, missing mandate field and rule-set load failure each yield owner; verify with `bun test apps/core/src/authz/pipeline --test-name-pattern "INV-AUTHZ-004"`.
- [ ] 4.4 Implement `appendGrant` (owner actor, tier ≤ 2, exact matcher, mandate-scoped) and grant matching; verify with `bun test apps/core/src/authz/grants` (INV-AUTHZ-007, INV-AUTHZ-010: no cross-task match, per-destination network grants, tier-3 grant rejected).
- [ ] 4.5 Implement coverage gaps from capability flags; verify with `bun test apps/core/src/authz/mandate --test-name-pattern "INV-AUTHZ-008"`.
- [ ] 4.6 Redact argv and paths through `credentials` before storing actions and grants; verify with `bun test apps/core/src/authz --test-name-pattern "redact"` (a secret in argv is stored as a marker; the decision still carries reason credential).

## 5. Acceptance corpus

- [ ] 5.1 Build the labelled action corpus as fixtures in `apps/core/src/authz/acceptance/fixtures/` from the baseline action classes (`repeatedQuestions.byActionClass`, `authorizations.byActionClass`) with redacted, synthetic argv (no private data from `scripts/baseline/out/private/`), plus an adversarial interpreter set; verify with `bun test apps/core/src/authz/acceptance`, which prints the five counts from the spec's "Acceptance metrics" requirement and fails on a miss.
- [ ] 5.2 manual: the owner checks that each corpus row's label (S5 class, tier, expected outcome) matches their intent for that action class.

## 6. Integration checks

- [ ] 6.1 Run the authz suite with `--rerun-each 10`; verify with `bun test apps/core/src/authz --rerun-each 10`.
- [ ] 6.2 Run the gates: `openspec validate --all --strict` and `bun run check:fast`; both exit 0 and their output is pasted into the PR.
