# Proposal: authz-mandates (C9, capability `authorization`)

**Stage:** 05 (acceptance criteria). This change locks the acceptance bar for mandates and the deterministic decision pipeline; no product code before step 05 sign-off (AGENTS.md R1, `docs/process/stages.md` H1).

**Serves:** `docs/product/vision.md` U2 (scope-covered actions are not asked; the rest reach the owner once), U1 (dispatch carries an explicit scope), P1, P3 (every automatic decision is judged against an explicit, auditable scope; models judge, never define scope), P5, P8; §8 candidate "auto mode in layers" restated for v1 by OD6 (scope → deterministic rules → owner; unavailable means not allowed; no decision model). `docs/security.md` S5. Architecture: `docs/architecture/overview.md` §2.7, §4.3, §5 DP-03/DP-06/DP-25, §9, INV-AUTHZ-001..004/-007/-008, Q12, Q18, review finding RC8.

## Why

Every agent action that talktalk lets through without asking must be justified by a scope the owner wrote, and every action that touches what `docs/security.md` S5 lists (irreversible, externally visible, credentials, trust configuration) must reach the owner every time. Today the owner grants permissions one action at a time in chat, the same kinds of questions come back across lanes, and nothing records what was allowed or why. Slice 1 needs a mandate per task, a normalizer that turns agent requests into comparable actions, a classifier with the S5 hard list, exact-match grants, and a pipeline that is deterministic code end to end.

## Current workflow and baseline

From `docs/product/current-state.md` §3 and `scripts/baseline/out/baseline.json`:

- `authorizations.grants` = 11, `authorizations.oneShotGrants` = 11: every grant covered one action; `authorizations.byActionClass.keychain-or-credentials` = 5 concerned Keychain or credentials; grants occurred in `authorizations.lanesWithAGrant` = 6 lanes.
- `repeatedQuestions.laneQuestionsAndGrants` = 31 questions/grants fall into `repeatedQuestions.actionClassesAskedMoreThanOnce` = 6 action classes; `repeatedQuestions.repeatAsksAcrossLanes` = 25, `repeatedQuestions.repeatAsksWithinSameLane` = 7.
- No written scope exists; what an agent may do is whatever its own permission mode allows, and permission gates differ per agent (omp does not gate new-file writes; spike S1 §4).

## What Changes

- **Mandate** model: created in the same transaction as its task or run, versioned, widened only by owner decisions; `externalEffects` always empty; `maxFixRounds ≤ 2`.
- **Policy templates** per (repo × task kind), owner-edited and versioned; a missing template is set once by the owner.
- **Action normalizer**: agent requests → `Action {kind, argv, cwd, paths, host/port, contentDigest?}`, with canonical paths and deterministic shell parsing.
- **Content digest** binding for interpreter and script actions.
- **Risk classifier** with reasons and tiers, including the S5 hard list and `trust_config` (status gap G-3).
- **Decision pipeline** (no model): hard list → owner; deny rules → deny; inside scope + exact grants → allow; everything else → owner. Classification errors → owner.
- **Grants**: exact argv + cwd (+ digest for interpreters), per network destination, tier ≤ 2 only, scoped to one mandate; a short owner-editable prefix allowlist for non-executing commands.
- **Coverage gaps** from adapter capability flags recorded on the mandate and shown at dispatch.

## Capabilities

### New Capabilities

- `authorization`: mandates and templates, action normalization, risk classification, the S5 hard list, grants, and the deterministic decision pipeline that every agent request and (from Slice 2) every Bot tool call passes.

### Modified Capabilities

None.

## Scope

In scope: owned path `apps/core/src/authz/**` (overview §11.2).

Non-goals:
- A decision model or LLM reviewer (OD6; removed in revision 2).
- The approval state machine, cards, acknowledgements, expiry and routing (`decision-relay`, C13); attention queue (`attention`, C10).
- Applying decisions to an agent (`codex-adapter`, `decision-relay`) and OS enforcement (`lane-host` sandbox).
- Bot tool permission UX and `explicit`/`inferred` intent labelling (Slice 2, `bot-runtime-models` C17); this change provides the `intent` field and refuses `inferred` without confirmation.
- Credential storage and injection (`credentials`, `dispatch`); this change only lists credential refs in the mandate scope.
- Template and mandate editing UI (`shell-lanes-approvals`, C14).

## Guardrails and human review points

- Authorization scope: the mandate (template + owner grants). Models never write a mandate (INV-AUTHZ-003).
- Uncertain or unclassifiable decisions go to the owner; unavailable means not allowed (INV-AUTHZ-004).
- S5 classes always go to the owner; tier 3 never offers "Allow for task" (INV-AUTHZ-001).
- Human checkpoints: the owner creates or confirms each repo template once (including the prefix allowlist and any credential refs — tier 3 confirmation, Q18); the owner sees the mandate and its coverage gaps on the dispatch card; the owner reviews the hard-list rule table in this change's PR (manual task).

## Success criteria

- Zero automatic allows of S5-class actions on the labelled action corpus and on property tests.
- Every action that is inside scope and exactly matches a rule or grant is allowed without an owner item; every other action reaches the owner or is denied with a reason.
- Within one task, an action granted "Allow for task" is never asked again unless its argv, cwd, destination or content digest changed.
- Measurable targets are in the spec's "Acceptance metrics" requirement.

## Security considerations

The pipeline is the first line; the lane sandbox is the backstop when classification misses (overview §4.3). Prompt injection is addressed by binding interpreter grants to the content of the code they run (RC8), by taking intent only from owner input, and by never letting model output widen a mandate. Decision records store redacted argv only (INV-CRED-001).

## Risks

- Shell parsing of agent command strings is a source of misclassification → parse failure routes to the owner; the sandbox limits the blast radius.
- The interpreter list can be incomplete → any program inside the worktree is treated as an interpreter; the list is code with a fixture table reviewed by the owner.
- Too many owner questions if templates are thin → the acceptance metrics count owner items per eval change, and templates are owner-editable.

## Dependencies

- `protocol` (C0): risk/tier enums including `trust_config` (G-3), action kinds, reason codes, invariant registry.
- `core-store` (C1): `commit()`, CAS on mandate version, audit rows, migration registration.
- **Added versus overview §11.2** (both batch 1.1, so the batch order is unchanged): `agent-adapters` (C2) for the normalized `request.opened` shape and capability flags; `credentials` (C3) for redaction of argv and paths before storage.
- Consumed by `dispatch` (C11: mandate at dispatch), `decision-relay` (C13: pipeline and grants), `bot-runtime-models` (C17, Slice 2).
