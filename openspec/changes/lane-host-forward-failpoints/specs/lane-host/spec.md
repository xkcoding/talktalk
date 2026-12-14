# Spec Delta: lane-host

## Purpose

Runs each coding-agent lane under a small trusted process that owns the agent's stdio, journals every message before it is acted on, survives core restarts, and confines the agent and everything it starts in a per-lane OS sandbox that cannot reach the owner channel.

## ADDED Requirements

### Requirement: Forward interruption points
The lane host SHALL offer two interruption points on each admitted core write: one after the write's `out` journal record is durable and before any byte reaches the agent's stdin, and one after the stdin write and before the write result is sent to the core. Each point SHALL receive only the write's outbox id and claim epoch. A write refused before it is journaled SHALL reach neither point; a write whose stdin write fails SHALL NOT reach the second point.

#### Scenario: Lane host lost before the forward
- **WHEN** the lane host is ended at the point before the forward while handling a write (R, 1)
- **THEN** the lane journal holds exactly one `out` record for (R, 1), the agent has received the line 0 times, and the core receives no write result for (R, 1) (its write resolves as no lane host)

#### Scenario: Lane host lost after the forward
- **WHEN** the lane host is ended at the point after the forward while handling a write (R, 1)
- **THEN** the lane journal holds exactly one `out` record for (R, 1), the agent has received the line exactly 1 time, and the core receives no write result for (R, 1)

#### Scenario: Refused write reaches no point
- **WHEN** a write with a claim epoch older than the newest seen for its row, or a write while the journal is unavailable, arrives with both points armed
- **THEN** neither point runs, the core receives the refused or unavailable result as before, and nothing reaches the agent

#### Scenario: Points see no content
- **WHEN** a point runs for a write whose line carries an injected secret value
- **THEN** the point's arguments are the outbox id and claim epoch only, and the secret value appears in no argument

#### Scenario: Stdin write fails after the first point
- **WHEN** the agent's stdin closes between the first point and the stdin write
- **THEN** the core receives the failed result for (R, 1) as before and the second point does not run

### Requirement: Interrupted writes are never resent
A write interrupted by the loss of its lane host SHALL NOT be delivered to the agent again by the lane host or by the lane-host endpoint of a restarted core; the agent's receipt count for that write SHALL stay at what it was when the lane host ended. The lane host decides nothing about the outcome: the core sees no write result, and resolving it is left to the core's unknown-outcome handling and the owner. (INV-OUTBOX-002, INV-LANE-002)

#### Scenario: Core restart after the loss
- **WHEN** after either interruption the core is stopped and a new core is started on the same control directory and database
- **THEN** the new core finds no lane host for the lane (its probe reports none), the agent's receipt count for (R, 1) is still 0 or 1 respectively, and the journal still holds exactly one `out` record for (R, 1)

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

#### Scenario: Duplicate delivery after a lost lane host (INV-OUTBOX-002)
- **WHEN** the agent receives an interrupted write more than once, or receives the before-forward write at all
- **THEN** the forward interruption suite fails

#### Scenario: Forward before journal (INV-LANE-001)
- **WHEN** an interruption point finds no durable `out` record for its write
- **THEN** the forward interruption suite fails

#### Scenario: Interruption reachable in production (INV-SLICE1-004)
- **WHEN** the production entry's lane host holds anything other than the no-op points, or a production source file names a failpoint
- **THEN** the production no-op suite fails
