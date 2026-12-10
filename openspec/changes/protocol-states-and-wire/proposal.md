# Proposal: protocol-states-and-wire (C0, capability `protocol`)

- **Stage:** 05 (acceptance criteria). No product code until the owner signs step 05 (AGENTS.md R1, stages.md H1).
- **Serves:** `docs/product/vision.md` P8 (explicit state machines, narrow interfaces), P5 (honest durability: `outcome_unknown`, idempotent command ids), P3 (risk tiers and scope vocabulary), P1 (push-based status, no polling), P2 (`done` only through evidence), P4 (structured channels), P9 (one state vocabulary rendered the same everywhere); use cases U1 and U2 (Slice 1) and, as shared vocabulary, U3–U5; decisions D-001 (IM must reuse the same core: transport-independent protocol), D-002 (task kinds `change` / `free`), D-013 (stack).
- **Architecture:** `docs/architecture/overview.md` §2.1, §2.14, §2.16, §4.2, §8.3, §10, §11.2 (C0), §12.3 (gaps G-1…G-12, approved; G-1 label 收尾中).

## Why

Every Slice 1 change (C1–C16) must name the same states, reasons, ids, messages and errors. Today the only state vocabulary is `design/system/status.json` (a design file the core cannot import) and `packages/protocol` exports nothing but `PROTOCOL_VERSION = 0`. Without one typed vocabulary, parallel lanes would invent overlapping names, and the core, shell, lane host and `tt` CLI would disagree on the wire — the class of drift P8 says must be prevented by mechanism, not review.

**Current workflow and baseline** (`scripts/baseline/out/baseline.json`):
- Status is pulled, not pushed: 55 hand-typed progress asks (`statusPolls.manualPolls`) and 637 scheduled status wakeups (`statusPolls.scheduledStatusCommands`) in 60 days. The snapshot + change stream defined here is the mechanism that replaces both.
- 42 mid-task decisions were relayed by hand (`relays.decisionRelays`); routing an answer back needs a stable request identity (`requestKey`) and an origin on every owner-facing item, both defined here.
- 13 credential-bearing items leaked into chats (`credentials.credentialItemsTotal`); the wire must make it structurally impossible for a secret value to travel core → client.

## What Changes

- **State vocabulary** in `packages/protocol`: every display entity, state, allowed transition and reason code, plus per-state notification semantics and risk tiers, as typed constants. A transition guard rejects anything not listed.
- **Registry gap additions** to `design/system/status.json`: G-1 `task.finalizing` (收尾中), G-2…G-11 as approved, and G-13…G-18 (below; owner confirmation at sign-off). No existing key is removed. G-7 and G-12 make no registry change.
- **Parity check:** `status:check` and a protocol test assert key-set equality between `status.json` and the protocol table (entities, owners, states, transitions, reasons, notify semantics, risk ids and tiers).
- **Wire schemas** for three channels — owner channel (shell / dev tools ↔ core), lane-host channel (lane host ↔ core), `tt` channel (`tt` CLI ↔ lane host) — with NDJSON framing, size limits, handshake and version rules, snapshot + change stream, the Slice 1 command catalogue and row schemas.
- **Ids, timestamps, error model** (typed error codes, retryability) and **secret-typed fields** (allowed only in `credential.set.args.value`, the owner token `hello.token` and `lane.hello.laneToken`; never core → client).
- **Client transport library:** platform-free connection, reconnect, resubscribe-with-fresh-snapshot, same-`commandId` resend, duplicate-change drop, `core.*` connection states.
- **Attempt control version** for send-gate preconditions, so resolving one approval does not invalidate a queued answer to another.
- **Invariant registry seed** (`packages/protocol/invariants.json`, 114 entries): the 19 core Slice 1 invariants of overview §10.1, the Slice 1 entries of §10.2, the new ids defined by the other Slice 1 change specs, and C0's own INV-PROTOCOL-001…003, 005…007; the meta-test is extended with owners so not-yet-built invariants are reported as pending and become failures once their owning change is archived.
- `PROTOCOL_VERSION` becomes `{ major: 1, minor: 0 }` (**BREAKING** for nothing: no consumer exists yet).

**Gaps beyond G-1…G-12 (owner to confirm; numbering per the lead):**
- G-13: `approval.sending → superseded` with reasons `cleared`, `task_ended` (cleared or cancelled before delivery, overview §7.2; capability `decision-relay`).
- G-14: task transitions the reviewed flows need — `verifying → running` (fix turn, §2.6.5, §7.1), `verifying → cancelled`, `queued → failed` (lane could not start), `blocked → outcome_unknown` (answer in flight when the lane is lost), `awaiting_review → cancelled` (discard, §6), `awaiting_review → verifying` (owner-requested re-verify), `finalizing → verifying | failed | outcome_unknown | awaiting_review` (§2.8.4), `awaiting_merge → failed | running | cancelled` (§2.8.4, Q20, §6), `outcome_unknown → awaiting_review` (owner accepts automatically collected passing evidence, Q9).
- G-15: `task.awaiting_merge` reason `ci_failed` (Q20; proposed by the D1 design lane).
- G-16: `task.blocked` reason `remote_diverged` (capability `verification`).
- G-17: `core.disconnected` reason `version_mismatch` (protocol mismatch banner).
- G-14 also carries `queued → outcome_unknown` with reason `setup_unconfirmed` (lane setup crashed and the worktree probe is inconclusive while the task is still `queued`; the owner resolves it, P5; capability `dispatch`).
- G-18: entity `question` — `pending`, `sending`, `answered`, `superseded` (`task_ended`, `cleared` = Codex cleared the request), `delivery_failed` (`agent_disconnected`); labels from the D1 design lane (its "G-14"); row `question` on topic `questions`; owner command `question.resend` (catalogue 25 commands); send-gate field `questionState` (capabilities `decision-relay`, `attention`, `work-surfaces`).
- Not a gap but new wire surface: client → core `presence{focused, visible}` frame (notification suppression moves to the core, spike S5) and read-only `settings.notificationPermission` (capability `closed-shell-notifications`).

## Capabilities

### New Capabilities

- `protocol`: the shared vocabulary between core, shell, lane host and `tt` — state enums and transitions with `status.json` parity, ids, wire schemas for the three channels, error model, the client transport library contract, and the invariant registry with its meta-test rule.

### Modified Capabilities

_None (no specs exist yet)._

## Scope and non-goals

- **In scope:** everything under `packages/protocol/**`; gap additions to `design/system/status.json`.
- **Also owned** (recorded in overview §11.2): `design/system/status.ts` and `design/system/icons.ts` regenerated by `status:build` (no hand edits); the parity hook in `design/scripts/status.ts` (replaces the "not checked yet" branch only); mirror rows for the added states in `design/system/states.md` §6.2; `bun.lock` for the `fast-check` dev dependency. Widened by the lead (2026-12-10) for the planned D1 cleanup: deleting `design/prototypes/heroui/src/status/proposed.ts` and pointing its importers (`src/status/*`, `src/d1/*`, `tests/d1.spec.ts`) at the registry, dropping its proposal-only glyphs from `design/system/icons.json`, the stale notes about it in `design/prototypes/heroui/README.md` and `design/screens/{lanes-board,needs-you}/spec.md`, and the two catalogue lines in `design/prototypes/heroui/src/states.tsx` that repeated a registry label.
- **Non-goals:** socket servers, peer checks, token files (C5); lane host process and journal file format (C7); Codex message mapping (C8); reducers and decisions (C1, C9, C11–C13); UI (C4, C14); Bot, conversation, job, source, file semantics (Slices 2–4: carried unchanged from `status.json`); the IM transport (V §6). The protocol makes no decisions; it names states and rejects what is not listed.

## Guardrails and human review points

- The owner confirms at step 05 sign-off: G-13…G-18, `credential.set` as the single secret-carrying message (the one exception to INV-CRED-001's refs-only wire rule), the narrowed `lost_contact` meaning, labels and glyphs of the added states (design.md D3), the ownership extension, and the pending-invariant rule (design.md D9).
- After C0 is merged, `packages/protocol` and `status.json` change only through a lead-reviewed follow-up change to capability `protocol` (overview §11.3 hot spots); a later change that needs a new state or message lands that follow-up first.
- `status:check` and the protocol tests run in `bun run check:fast` and in CI (`bun run check`); either one fails on any parity difference.

## Success criteria

- Parity problems reported by `status:check` and the protocol parity test: 0.
- Every (entity, from, to) pair is decided by the guard as the table says: all listed pairs accepted, all other pairs rejected (exhaustive enumeration, not sampling).
- Every message type and row type has a valid fixture that round-trips and, per required field, an invalid fixture that is rejected.
- Secret-typed fields outside the allowlist: 0. Secret values in core → client frames in the property test: 0.
- Invariant registry meta-test: 0 failures; each seeded entry is either tested or pending with an active (unarchived) owning change.
- `openspec validate --all --strict` and `bun run check:fast` pass.

## Security considerations

- The owner token never reaches the WebView: the shell's Rust host injects it into `hello` (overview §2.14, ADR 0001 §4 amendment).
- Credential values cross the wire only inside `credential.set` (client → core, owner socket); never in results, rows, changes, errors, lane or `tt` frames, or logs (INV-CRED-001, SEC S1, AG N2).
- The `tt` channel accepts an allowlist of operations; every other name, including every owner command, is `not_permitted` (INV-SEC-001).
- Every inbound frame is decoded against its schema before use; an invalid frame is never applied (fail closed).

## Risks and dependencies

- **Depends on:** nothing (batch 1.0). **Depended on by:** every other change.
- Risk: a vocabulary error found later forces a follow-up through the hot spot. Mitigation: names taken verbatim from overview §2–§8 and `status.json`; owner confirmation of G-13…G-17 before lanes start; parallel lanes' names (D1 screens, `dispatch`, `verification`, `decision-relay`) were read and adopted where they named something first.
- Risk: seeding invariants before their tests exist weakens "every invariant has a test". Mitigation: pending only while the owning change is unarchived; the archive commit on the PR branch makes CI fail if the test is missing; C16 runs the strict slice check.
- Risk: the knip ratchet (baseline 0) flags exports with no consumer yet. Mitigation: everything public is exported from the package entry (`src/index.ts`).
