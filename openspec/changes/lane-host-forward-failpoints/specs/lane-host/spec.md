# Spec Delta: lane-host

## Purpose

Runs each coding-agent lane under a small trusted process that owns the agent's stdio, journals every message before it is acted on, survives core restarts, and confines the agent and everything it starts in a per-lane OS sandbox that cannot reach the owner channel.

## ADDED Requirements

### Requirement: Forward interruption points
The lane host SHALL offer two interruption points on each admitted core write: one after the write's `out` journal record is durable and before any byte reaches the agent's stdin, and one after the stdin write and flush have both succeeded and before the write result is sent to the core. Each point SHALL receive only the write's outbox id and claim epoch. A write refused before it is journaled SHALL reach neither point; a write whose stdin write fails SHALL NOT reach the second point.

#### Scenario: Lane host lost before the forward
- **WHEN** the lane host is ended at the point before the forward while handling a write (R, 1)
- **THEN** the lane journal holds exactly one `out` record for (R, 1), the agent has received the line 0 times, and the endpoint reports an unknown outcome for (R, 1)

#### Scenario: Lane host lost after the forward
- **WHEN** the lane host is ended at the point after the forward while handling a write (R, 1)
- **THEN** the lane journal holds exactly one `out` record for (R, 1), the agent has received the line exactly 1 time, and the endpoint reports an unknown outcome for (R, 1)

#### Scenario: Refused write reaches no point
- **WHEN** a write with a claim epoch older than the newest seen for its row, or a write while the journal is unavailable, arrives with both points armed
- **THEN** neither point runs, the core receives the refused or unavailable result as before, and nothing reaches the agent

#### Scenario: Points see no content
- **WHEN** a point runs for a write whose line carries an injected secret value
- **THEN** the point's arguments are the outbox id and claim epoch only, and the secret value appears in no argument

#### Scenario: Stdin write fails after the first point
- **WHEN** the stdin write throws before accepting any input
- **THEN** the core receives `lane_closed` and the second point does not run

#### Scenario: Flush fails after acceptance
- **WHEN** the sink accepts a write but the pending write or flush fails
- **THEN** the host skips the second point and closes the sending connection without a result, so the endpoint reports `outcome_unknown`

#### Scenario: Two writes to one slow agent
- **WHEN** a second write arrives while the first write to that agent is still flushing
- **THEN** the host SHALL wait for the first flush to settle before starting the second write and a later broken pipe cannot change the first result

### Requirement: Endpoint write outcomes
The core endpoint SHALL distinguish an unsent write from a sent write whose result was lost. An unknown outcome SHALL NOT authorize an automatic resend. (INV-OUTBOX-002)

#### Scenario: Closed before send
- **WHEN** there is no connection or it closes before the complete `lane.write` frame is sent
- **THEN** the endpoint returns `{ written: false, code: "no_lane_host" }`

#### Scenario: Closed after send before reply
- **WHEN** the complete `lane.write` frame has been sent and the connection closes before a matching reply
- **THEN** the endpoint returns `{ written: "unknown", code: "outcome_unknown" }`

#### Scenario: Reply before close
- **WHEN** the endpoint receives a matching `lane.writeResult` on the sending connection before it closes
- **THEN** it returns `{ written: true }` for success or preserves the reported failure and code

### Requirement: Deferred tt answer delivery outcomes
The core endpoint SHALL distinguish an unsent deferred answer from a sent answer with a lost delivery reply. Only a matching delivery reply SHALL confirm delivery or the absence of a waiter. An unknown outcome SHALL NOT authorize an automatic resend. (INV-OUTBOX-002)

#### Scenario: Closed before the answer was sent
- **WHEN** there is no connection or it closes before the complete `lane.ttReply` frame is sent
- **THEN** `deliver` returns `"no_lane_host"`

#### Scenario: Answer sent without a matching delivery reply
- **WHEN** the complete `lane.ttReply` frame has been sent and the connection closes before a `lane.ttDelivery` for its call id
- **THEN** `deliver` returns `"outcome_unknown"`

#### Scenario: Matching delivery reply before close
- **WHEN** the endpoint receives `lane.ttDelivery` for the same call id on the sending connection before close
- **THEN** `deliver` returns `"delivered"` for a positive reply and `"no_waiter"` for a negative reply

#### Scenario: Identical keys on two connections
- **WHEN** lanes A and B have pending writes and deferred answers with identical keys, only B replies and A disconnects
- **THEN** only B's results are confirmed and both requests sent to A resolve as unknown

### Requirement: Production never interrupts a forward
The production lane-host entry SHALL compose the no-op interruption points, and nothing in production (environment, envelope, sockets, agent or `tt` input) SHALL be able to replace them. Production source files SHALL contain no failpoint names. (INV-SLICE1-004)

#### Scenario: Production entry composes the no-op
- **WHEN** the production lane-host entry starts a lane from an envelope on its input
- **THEN** the lane host it returns holds the shared frozen no-op points, and a write through it is sent to the agent once and reported written once

#### Scenario: Default composition
- **WHEN** a lane host or the lane-host run composition is built without interruption points
- **THEN** it holds the same frozen no-op points and the existing write, fencing and journal suites pass unchanged

#### Scenario: No failpoint names in production sources
- **WHEN** all production sources under `apps/core/src` are scanned recursively, excluding test files, `testing/` directories and test entries
- **THEN** neither `lane.before_forward` nor `lane.after_forward` occurs in them

### Requirement: Forward interruption critical errors
Each critical error listed in this requirement's scenarios SHALL never happen, and each SHALL have a test that names its invariant id and fails the run if it occurs.

#### Scenario: Wrong receipt count at agent EOF (INV-OUTBOX-002)
- **WHEN** at EOF the agent has recorded any before-forward line or anything other than one complete after-forward line
- **THEN** the forward interruption suite fails

#### Scenario: Forward before journal (INV-LANE-001)
- **WHEN** an interruption point finds no durable `out` record for its write
- **THEN** the forward interruption suite fails

#### Scenario: Interruption reachable in production (INV-SLICE1-004)
- **WHEN** the production entry's lane host holds anything other than the no-op points, or a production source file names a failpoint
- **THEN** the production no-op suite fails
