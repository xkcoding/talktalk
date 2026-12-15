# Spec Delta: dispatch

## ADDED Requirements

### Requirement: Git runs as a pinned program in a pinned environment
Every git invocation through the dispatch module's runner, including invocations other modules make
through it, SHALL execute `/usr/bin/git` regardless of `PATH`, with `PATH=/usr/bin:/bin`, lazy fetch
disabled, system and global configuration off, and no variable inherited from the core's
environment. (vision P3, P5)

#### Scenario: A relative PATH entry cannot substitute git
- **GIVEN** the core's `PATH` is `bin:/usr/bin` and the registered repository contains an executable `bin/git` that writes a marker file
- **WHEN** the dispatch module runs `git rev-parse HEAD` in that repository, and another module runs `git --version` through the same runner with that repository as working directory
- **THEN** both commands return the output of `/usr/bin/git` and the marker file does not exist

#### Scenario: Inherited git variables have no effect
- **GIVEN** the core's environment contains `GIT_DIR`, `GIT_SSH_COMMAND`, `GIT_CONFIG_PARAMETERS` and `GIT_EXEC_PATH` pointing at a fixture
- **WHEN** the dispatch module runs a git command against a registered repository
- **THEN** the command uses the pinned repository identity, and no fixture program runs

### Requirement: Caller additions to the git environment are restricted
A caller SHALL add only repository-identity, index, object-directory, author, committer, pager,
editor, protocol and pathspec variables to a git invocation. Any other variable, or a value that
differs from a runner-owned value, SHALL be refused with a typed error before any process starts.

#### Scenario: A caller tries to replace a runner-owned variable
- **WHEN** a caller passes `PATH`, `GIT_SSH_COMMAND` or `GIT_CONFIG_COUNT` as an additional variable for a git command
- **THEN** the runner refuses the call with a typed error and starts no process

#### Scenario: A caller repeats a runner-owned value
- **WHEN** a caller passes `GIT_CONFIG_GLOBAL=/dev/null`, the runner's own value
- **THEN** the command runs as before

### Requirement: Git without the lazy-fetch switch is refused
If the git program does not support disabling lazy fetch, every git invocation through the runner
SHALL be refused with a typed error that names the missing capability. (vision P5)

#### Scenario: Git without the lazy-fetch switch
- **GIVEN** the git program rejects `--no-lazy-fetch`
- **WHEN** any git command is requested through the runner
- **THEN** the request is refused with a typed error that names the missing capability, and no repository command runs

### Requirement: Other tools are never found through relative PATH entries
Programs other than git started by the runner SHALL be looked up only through absolute `PATH`
entries; empty and relative entries SHALL be ignored. (vision P3)

#### Scenario: A relative PATH entry cannot substitute another tool
- **GIVEN** the core's `PATH` contains a relative entry and the working directory contains a program of the requested name under that entry
- **WHEN** the runner starts that tool by name
- **THEN** the program under the relative entry does not run

### Requirement: Repository-local executable configuration never runs in the core
For every git invocation through the runner, configuration that names a program (ssh command,
file-system monitor, hooks, credential prompt and helpers, editors, pager, external diff, signing
programs) SHALL be overridden with an inert value that takes precedence over the repository's
configuration, with ssh fixed to `/usr/bin/ssh`, and filter drivers SHALL be cleared before every
subcommand. (vision P3, U1)

#### Scenario: Lazy fetch cannot run a planted ssh command
- **GIVEN** a repository with `extensions.partialClone=origin`, `remote.origin.promisor=true`, `core.sshCommand` set to a script that writes a marker file, and one missing tree object
- **WHEN** a module runs `git ls-tree -r HEAD` in it through the runner without the dispatch configuration listing
- **THEN** the marker file does not exist and no fetch is attempted

#### Scenario: The effective ssh command is fixed
- **GIVEN** a repository whose own `core.sshCommand` is a script
- **WHEN** the runner reports the effective `core.sshCommand` for that repository
- **THEN** it is `/usr/bin/ssh`

#### Scenario: Planted programs do not run during dispatch work
- **GIVEN** a repository whose own configuration sets `core.fsmonitor`, `core.hooksPath` with a `post-checkout` hook, a smudge filter, `gpg.program` with `commit.gpgSign=true`, and `core.sshCommand`, each to a script that writes its own marker file
- **WHEN** the dispatch module computes the worktree digest, creates the attempt worktree and creates a candidate commit in it
- **THEN** each operation completes and no marker file exists

#### Scenario: Git LFS style filters stay harmless
- **GIVEN** a repository whose configuration defines `filter.lfs.clean`, `filter.lfs.smudge`, `filter.lfs.process` and `filter.lfs.required=true`
- **WHEN** the dispatch module validates a change and creates the attempt worktree
- **THEN** both succeed and the filter programs never run

### Requirement: Repositories whose configuration cannot be neutralised are refused
Before running git against a registered repository, the dispatch module SHALL list the repository's
own configuration file without following includes and SHALL refuse it, with a typed error naming the
key but never its value, when the file is not a regular file or holds an include, a partial clone or
promisor remote, a per-remote program, a URL-scoped credential helper, a proxy or alternate-refs
command, a merge or diff driver program, or worktree configuration. (vision P3)

#### Scenario: Conditional include
- **WHEN** the repository's configuration has `includeIf.gitdir:/.path`
- **THEN** the dispatch module refuses with an error naming that key and runs no other git command against the repository

#### Scenario: Partial clone repository
- **GIVEN** the repository of the lazy-fetch scenario
- **WHEN** the dispatch module computes its worktree digest
- **THEN** it refuses with an error naming `extensions.partialclone`, the marker file does not exist, and no fetch is attempted

#### Scenario: Configuration file replaced by a symlink
- **WHEN** the repository's configuration file is a symlink to a file outside the repository
- **THEN** the dispatch module refuses before running any git command against the repository

#### Scenario: The refusal never discloses a value
- **WHEN** a refused key's value contains a token-shaped string
- **THEN** neither the refusal, the gate output, the audit trail nor the logs contain that value

### Requirement: Configuration refusals reach the owner
A configuration refusal is an automatic decision whose authorization scope is exactly the refused-key
list; other keys are honoured. No other git command SHALL run against the repository in the refused
operation. The dispatch gate SHALL refuse with `change_invalid` and an owner-facing message naming
the key; a refusal during an attempt SHALL surface through the owner-visible warning used for a
changed alternates file. The owner decides. (vision P1, P3)

#### Scenario: An include outside the repository is never read
- **GIVEN** a registered repository whose configuration has `include.path` naming a FIFO outside the repository, and a writer that records whether any process opens that FIFO for reading
- **WHEN** the owner dispatches a change from that repository
- **THEN** the gate refuses with `change_invalid` whose output names `include.path`, the FIFO was never opened for reading, and the refusal arrives before the git timeout

#### Scenario: Configuration changes during an attempt
- **GIVEN** an attempt whose repository was dispatched cleanly
- **WHEN** a refused key is added to the repository's configuration before the next quiescence sample or candidate creation
- **THEN** that effect fails before any git command other than the configuration listing runs, the task's last progress shows the owner-visible warning naming the key, and later samples keep failing the same way without writing to the repository until the key is removed

#### Scenario: Worktree setup on a refused repository
- **WHEN** the worktree effect runs and the repository's configuration holds a refused key
- **THEN** setup fails as `failed(agent_start)` with the warning naming the key, and nothing is created

### Requirement: Fetches and pushes keep the owner's transport
The runner SHALL keep honouring `remote.origin.url` and the remote settings that name no program,
SHALL use `/usr/bin/ssh` for ssh transports, and SHALL NOT add credentials, an ssh agent socket or a
home directory to the environment. The remote side of a local-path transport SHALL run with the
remote repository's own configuration. (vision U1)

#### Scenario: Candidate fetch from a local bare origin
- **GIVEN** a registered repository whose `origin` is a local bare repository
- **WHEN** the dispatch module creates a candidate, fetching the target branch from `origin`
- **THEN** the fetch succeeds and the candidate records the fetched target commit

#### Scenario: Push to a local bare remote still runs the remote's hooks
- **GIVEN** a local bare remote with a `reference-transaction` hook that appends to a log
- **WHEN** a lane branch is pushed to it through the runner
- **THEN** the push succeeds and the log records exactly one `committed` entry for it

### Requirement: Unknown answer deliveries and session writes go to the owner
The executor SHALL treat a lost delivery reply as ambiguous. A `transport_lost` refusal is ambiguous
for turns unless the reason is `session_closed` or `lifecycle_closed`. For answers it is ambiguous
only for `response_write_unknown` or `write_outcome_unknown`. The `once` row becomes `unknown` and goes to
the owner. The executor SHALL never retry automatically or fail the task for this reason.
Only the owner's re-dispatch starts new work. (INV-OUTBOX-002; vision U2, P5)

#### Scenario: Answer delivery reply lost
- **GIVEN** a running attempt with an open `tt` question and an owner answer queued as `agent.answer`
- **WHEN** the lane endpoint reports that the delivery's outcome is unknown
- **THEN** the `agent.answer` row is `unknown`, the delivery was attempted exactly once, and the task is not `failed`

#### Scenario: No resend after drains and a restart
- **GIVEN** the unknown `agent.answer` row of the previous scenario
- **WHEN** the worker drains again and the core restarts, with no owner command
- **THEN** no delivery is attempted again and no new `agent.answer` row exists for that question

#### Scenario: Resolution window expires
- **GIVEN** the unknown `agent.answer` row and no journal fact confirming it
- **WHEN** the resolution window's timer fires
- **THEN** the task becomes `outcome_unknown` with reason `lost_contact`, or `lane_host_lost` when the lane host is gone, and an owner `task.retry` is rejected with `invalid_transition`

#### Scenario: Session response write lost
- **WHEN** the agent session refuses an answer with `transport_lost` and reason `response_write_unknown` or `write_outcome_unknown`
- **THEN** the `agent.answer` row is `unknown`, never `failed`

#### Scenario: Connection already closed before a write
- **GIVEN** the transport is already closed when a turn reaches it
- **WHEN** the session returns `transport_lost` with reason `connection_closed` before writing any bytes
- **THEN** the row is `unknown` and follows the owner review path without automatic retry because the same reason can also arrive during an in-flight write

#### Scenario: Codex normalizes a closed transport during a response
- **WHEN** the response transport reports `connection_closed` and Codex returns `transport_lost` with `response_write_unknown` to the executor
- **THEN** the answer remains `unknown` and is never resent automatically

### Requirement: Confirmed refusals keep failing definitively
The executor SHALL record a definitive failure for `no_lane_host`, `no_waiter` and session refusals
with codes other than `transport_lost`. For `transport_lost`, it SHALL fail turns refused by
the `session_closed` or `lifecycle_closed` guard and answers with any reason other than
`response_write_unknown` or `write_outcome_unknown`. (INV-DISPATCH-010)

#### Scenario: Session refuses a response without reporting an unknown write
- **WHEN** the session's `respond` directly returns `transport_lost` with reason `connection_closed`
- **THEN** the `agent.answer` row is `failed`, consistent with the approval relay

#### Scenario: Nothing was sent
- **WHEN** the lane endpoint reports `no_lane_host` or `no_waiter`, the session refuses with `invalid_origin`, or a guard returns `transport_lost` with reason `session_closed` or `lifecycle_closed`
- **THEN** the row is `failed` with that error

### Requirement: Critical errors of the git runner and unknown sends
The conditions in the scenarios below SHALL never happen. Each SHALL be covered by at least one
automated test that fails if it happens.

#### Scenario: Execution and disclosure failures are caught
- **WHEN** the suite runs
- **THEN** tests fail if the core executes a program named by repository configuration or found through a relative `PATH` entry, if git runs from any path other than `/usr/bin/git`, if a file named by an include is opened, if a lazy fetch starts, or if a refused configuration value appears in an error, output or log

#### Scenario: Refusal failures are caught
- **WHEN** the suite runs
- **THEN** tests fail if a repository with a refused key is dispatched, or if any git command other than the configuration listing runs against it in the refused operation

#### Scenario: Unknown send failures are caught
- **WHEN** the suite runs
- **THEN** tests fail if an unknown answer delivery or session write is recorded as `failed`, is attempted a second time without an owner command, or leaves the task in `failed`
