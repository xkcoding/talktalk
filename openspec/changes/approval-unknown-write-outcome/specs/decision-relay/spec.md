# Spec Delta: decision-relay

## ADDED Requirements

### Requirement: An answer with an unknown write outcome goes to the owner, never back to the agent
When the session reports an answer's write outcome unknown (`transport_lost` with `response_write_unknown` or `write_outcome_unknown`), the `relay.answer` effect SHALL end `unknown`, never `failed` or `pending`, and its unknown hook SHALL move an owner approval or Codex question from `sending` to `delivery_failed(agent_disconnected)` with decider `code:relay.unknown`, or escalate an automatic answer to the owner without upgrading it. (INV-OUTBOX-002, INV-APPROVAL-003)

#### Scenario: Owner answer lost with its lane host
- **WHEN** the owner allows approval A for request 41 and the session's `respond` returns `transport_lost` with reason `response_write_unknown` or `write_outcome_unknown`
- **THEN** the `relay.answer` row is `unknown` with reason `ambiguous`, approval A is `delivery_failed` with decider `code:relay.unknown`, exactly one notification candidate is pending for A, and exactly one `relay.answer` effect exists

#### Scenario: Automatic answer lost with its lane host
- **WHEN** an automatic `accept` for an open request with no approval yields `transport_lost` / `response_write_unknown`
- **THEN** the row is `unknown` and the request is escalated to the owner with options `allow_once` and `deny`, never with a task grant

#### Scenario: Codex question answer lost with its lane host
- **WHEN** the owner's answer to a Codex `item/tool/requestUserInput` question yields `transport_lost` / `response_write_unknown`
- **THEN** the row is `unknown` and the question is `delivery_failed` with decider `code:relay.unknown`

### Requirement: An unknown answer reaches the owner once and is never resent automatically
After an unknown answer outcome, nothing SHALL be queued or written again for that request without an owner command, and an owner resend SHALL write nothing while the adapter holds the request as sent. The owner SHALL be notified exactly once for that answer, on the existing approval or question item with its lane context. A journal fact that later proves the write SHALL resolve it through the existing journal resolver. Uncertain decisions go to the owner. (INV-OUTBOX-002)

#### Scenario: Unknown never triggers a resend
- **WHEN** the worker drains again and the core restarts after that unknown outcome, with no owner command
- **THEN** no new `relay.answer` effect is created for request 41, the row is still `unknown`, and the session's `respond` was called exactly once

#### Scenario: Lane loss races the unknown result
- **WHEN** the lane-lost handling moves approval A to `delivery_failed` before or after the unknown result is applied
- **THEN** approval A made exactly one transition to `delivery_failed` and exactly one notification candidate is pending for it

#### Scenario: Owner resend after an unknown write
- **WHEN** the owner requests a resend for an approval or Codex question whose current answer is `unknown`, even if the adapter lists request 41 as open
- **THEN** the relay SHALL refuse the command before queueing another effect, preserve the original effect id, and leave exactly one delivery failure and one pending notification
- **AND** a subsequent journal `out` for that effect followed by `request.resolved` SHALL mark the effect `done` and the approval `allowed_once` for an allow-once decision or the question `answered`, with no second response

### Requirement: Answers that were not sent keep the failure path
Every other refusal from the agent session, including a host refusal, a stale gate and a cleared request, SHALL keep today's behaviour: the `relay.answer` row is `failed`, the approval or question moves to `delivery_failed` with decider `code:relay.write_failed`, and the owner may resend while the request is open on a live connection. (INV-APPROVAL-003)

#### Scenario: Host refused the write
- **WHEN** the session's `respond` returns `invalid_origin` / `host_response_refused` for approval A
- **THEN** the row is `failed`, approval A is `delivery_failed` with decider `code:relay.write_failed`, and an owner resend on the live connection moves it to `sending` with one new effect

#### Scenario: Other transport loss is not reclassified
- **WHEN** the session's `respond` returns `transport_lost` with a reason other than `response_write_unknown` or `write_outcome_unknown`
- **THEN** the row is `failed` as before

### Requirement: A tt answer with an unknown delivery is a distinct, final failure
When the lane endpoint reports a `tt` answer as sent with an unknown delivery outcome, the `relay.tt` effect SHALL end `failed` with error `outcome_unknown`, never `ambiguous` (which would re-run the idempotent effect automatically), and the question SHALL move to `delivery_failed(agent_disconnected)` with decider `code:relay.tt_unknown`; a "no lane host" result keeps `code:relay.tt_failed`. Only `question.resend` delivers again. Depends on an unknown `deliver` outcome. (INV-OUTBOX-002)

#### Scenario: tt answer lost with its lane host
- **WHEN** the owner answers a `tt ask` question and the endpoint's `deliver` returns `outcome_unknown`
- **THEN** the `relay.tt` row is `failed` with error `outcome_unknown`, the question is `delivery_failed` with decider `code:relay.tt_unknown`, `deliver` was called exactly once, and one notification candidate is pending for the question

#### Scenario: tt answer with no lane host
- **WHEN** the endpoint's `deliver` returns `no_lane_host`
- **THEN** the question is `delivery_failed` with decider `code:relay.tt_failed`, as before

### Requirement: Critical errors for unknown answer outcomes
Acceptance MUST catch: an unknown `once` answer recorded `failed`; an unknown outcome re-queued, re-run or resent without an owner command; a second notification for one unknown answer; an owner resend writing bytes for a request held as sent; an automatic answer upgraded on failure; a not-sent refusal reclassified as unknown. Each SHALL fail on the observable outbox row, state row, audit decider, notification candidates or session call count.

#### Scenario: Negative control for the executor mapping
- **WHEN** the answer executor is reverted in the test to map every refusal to `failed`
- **THEN** the "Owner answer lost with its lane host" test fails because the row is `failed` and the decider is `code:relay.write_failed`
