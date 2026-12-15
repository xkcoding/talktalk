# Spec Delta: codex-adapter

## ADDED Requirements

### Requirement: Lane write outcomes keep their meaning at the write port
The write port that backs a Codex session with the lane endpoint SHALL map each endpoint write outcome exhaustively: written to a written receipt; a lane-host refusal, or "no lane host" with nothing sent, to a not-written receipt (`stale_claim` for the fence refusal, `lane_closed` otherwise); "sent, outcome unknown" and an endpoint rejection to a rejected promise, the contract's unknown. It SHALL pass the line once, without the transport's trailing line feed. (INV-OUTBOX-002, INV-ADAPTER-005)

#### Scenario: Unknown outcome rejects
- **WHEN** the endpoint resolves a write as sent with outcome unknown
- **THEN** the write port's promise rejects, and no not-written receipt is returned

#### Scenario: Nothing sent keeps a refusal
- **WHEN** the endpoint resolves a write as "no lane host" because no lane host was connected
- **THEN** the write port returns `{ written: false, reason: "lane_closed" }`, as before

#### Scenario: Fence refusal
- **WHEN** the lane host refuses a write with `stale_epoch`
- **THEN** the write port returns `{ written: false, reason: "stale_claim" }`

#### Scenario: Line and identity
- **WHEN** the transport writes `{"id":0,"result":{"decision":"accept"}}` followed by one line feed under outbox R and claim epoch 2 for lane L
- **THEN** the endpoint receives exactly one write for lane L with outbox R, claim epoch 2 and the line without the trailing line feed

#### Scenario: Endpoint failure is unknown
- **WHEN** the endpoint's write promise itself rejects
- **THEN** the write port's promise rejects

### Requirement: An unknown response write is never reopened or resent
When a response write ends with an unknown outcome, the adapter SHALL NOT return the request to `open`, SHALL NOT write a second response for it, and SHALL report `transport_lost` / `response_write_unknown`; a later `request.resolved` for it SHALL be `ambiguous`. Only a not-written receipt SHALL reopen the request (today's behaviour). The uncertain decision goes to C13 `decision-relay`, which routes it to the owner. (INV-OUTBOX-002, INV-APPROVAL-002)

#### Scenario: Lane host lost after the frame was sent
- **WHEN** an approval response for request 41 is written through the lane write port and the endpoint resolves it as sent with outcome unknown
- **THEN** `respond` returns `transport_lost` / `response_write_unknown`, the endpoint recorded the line exactly once, and the request map never shows request 41 as `open` again

#### Scenario: Unknown never triggers a resend
- **WHEN** after that unknown outcome the caller sends a second answer for request 41, including a decline
- **THEN** the second answer is refused before any write and the endpoint records no second line for request 41

#### Scenario: Not-sent write keeps today's behaviour
- **WHEN** the endpoint resolves the response write as "no lane host" because no lane host was connected
- **THEN** the request returns to `open` with the effect recorded as refused, `respond` returns `invalid_origin` / `host_response_refused`, and a following decline for request 41 is written once

#### Scenario: Resolution after an unknown write
- **WHEN** Codex's `serverRequest/resolved` for request 41 is journaled after a response write whose outcome was unknown
- **THEN** request 41 is classified `ambiguous`, never `answered` or `cleared`

### Requirement: Critical errors for uncertain lane writes
Acceptance MUST catch: a request reopened after an unknown write; a second response written for a request after an unknown write; an unknown endpoint outcome mapped to a not-written receipt; a not-written outcome mapped to an unknown (which would take away a safe owner resend). Each such error SHALL fail the suite on the observable request state or on the lines the fake endpoint recorded, not on internal helper calls.

#### Scenario: Negative control for the mapping
- **WHEN** the write port is replaced in the test by one that maps unknown to `{ written: false, reason: "lane_closed" }`
- **THEN** the "Lane host lost after the frame was sent" test fails because request 41 is `open` again
