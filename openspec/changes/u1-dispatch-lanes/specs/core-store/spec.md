## ADDED Requirements

### Requirement: Atomic send-gate writes
An effect MAY register a synchronous onInFlight hook. After checking the claim and all
preconditions, the store SHALL validate the hook writes like command writes and commit them
with the transition to in_flight. Each busy retry SHALL recompute them. Only the successful
commit SHALL publish, after the afterCommit fault point and before the executor runs.

#### Scenario: First turn enters flight
- **WHEN** the current holder passes the send gate for agent.start
- **THEN** queued becomes running in the transaction that records in_flight, with one publication

#### Scenario: Hook throws or returns refused writes
- **WHEN** the hook throws or validation or persistence filters refuse its writes
- **THEN** the store supersedes the claimed row with an audited reason, applies no hook writes, remains writable and does not invoke the executor
