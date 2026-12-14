## ADDED Requirements

### Requirement: Native contract tests use a socket root below the production limit

Each native transport contract scenario SHALL run under a fresh real-path root whose `<root>/run/lanes.sock` is below 104 UTF-8 bytes by the production check. The root SHALL carry a module marker and a random suffix, be 0700 before use and be removed afterwards; the probe SHALL refuse an unmarked root. Invariants: INV-TRANSPORT-001.

#### Scenario: Requested base at the old failing length

- **WHEN** the requested base is a real directory whose path is 71 bytes (with the old `.transport-XXXXXX` root name the helper socket path was exactly 104 bytes) and the tests run with that directory as the working directory
- **THEN** the root is created directly inside the requested base, its `run/lanes.sock` path is below 104 bytes, and the native `server` scenario binds both endpoints and passes

#### Scenario: Requested base at the largest length that fits

- **WHEN** the requested base is 78 bytes
- **THEN** the root is created inside the requested base and its `run/lanes.sock` path is 103 bytes

#### Scenario: Byte length, not character length, decides

- **WHEN** a candidate base contains multi-byte UTF-8 characters so that its character count fits but its byte count does not
- **THEN** that candidate is skipped

#### Scenario: Probe refuses an unmarked or malformed root

- **WHEN** the native probe receives a relative root or a basename other than `.tp` followed by exactly six ASCII letters or digits
- **THEN** it exits non-zero before dispatching the scenario or binding anything

#### Scenario: Roots removed

- **WHEN** a native scenario finishes, passing or failing
- **THEN** its root no longer exists

#### Scenario: Non-macOS hosts

- **WHEN** the tests run on a platform without the native listener
- **THEN** the native scenario asserts the typed `unsupported_listener` refusal instead of spawning a probe, and the allocation cases still run with injected candidates

### Requirement: A requested socket base is preferred, with temporary-directory fallbacks

A nonempty `TT_TEST_SOCKET_ROOT` SHALL name an absolute, existing directory. Only an over-budget resolved socket path permits fallback. With no override or after a length rejection, the allocator SHALL try the isolated temporary directory and then `/private/tmp`, skipping resolution, length and creation failures. Invariants: INV-TRANSPORT-001.

#### Scenario: Requested base too long

- **WHEN** the requested base resolves to an existing directory of 79 bytes or longer
- **THEN** the requested base is skipped and the root is created in the first fallback candidate whose socket path fits and where creation succeeds

#### Scenario: Invalid requested base

- **WHEN** the requested base is relative, missing, unresolvable or a regular file, even if its name is over budget
- **THEN** allocation fails before creation or fallback with an error naming `TT_TEST_SOCKET_ROOT`, the value and the reason

#### Scenario: Requested base not writable

- **WHEN** creating the root under the requested base fails (for example with `EPERM` under a sandbox)
- **THEN** allocation fails with the variable, path and error code and tries no other directory

#### Scenario: No base requested

- **WHEN** `TT_TEST_SOCKET_ROOT` is empty or unset and the working directory is deep
- **THEN** the root is created under one of the two temporary directories

### Requirement: Socket root allocation fails before any probe when nothing fits

When all eligible fallback candidates fail, the tests SHALL fail before any probe process starts, with one error that names every attempted candidate and either its resulting socket path length in bytes or its filesystem error code, and SHALL leave no directory behind. Invariants: INV-TRANSPORT-001.

#### Scenario: No candidate works

- **WHEN** every candidate is either too long or fails creation
- **THEN** allocation throws one error listing each candidate with its byte length or error code, no directory is created, and no probe process is spawned

### Requirement: Production socket path limit is unchanged by test root selection

Test root selection SHALL NOT change production behaviour: production code SHALL still reject an endpoint path of 104 or more UTF-8 bytes with `path_too_long` before any I/O ("Owner transport uses a protected Unix socket"), and no production transport source SHALL change. Invariants: INV-TRANSPORT-001.

#### Scenario: Production limit still enforced

- **WHEN** production code computes an endpoint path of 104 or more UTF-8 bytes
- **THEN** it throws `path_too_long` before any I/O, as the existing boundary test asserts

#### Scenario: Production sources untouched

- **WHEN** the change is reviewed
- **THEN** a diff of `apps/core/src/transport` against the base revision, excluding `testing/`, `*.test.ts` and `README.md`, is empty

### Requirement: Critical errors for the test socket root

Acceptance MUST fail if the change alters production transport behaviour (the 104-byte check, binding, listener or peer inspection), skips or weakens any of the 13 native scenarios, lets a native scenario run with a root whose `run/lanes.sock` is 104 or more bytes, reuses an existing directory as a root, leaves a root behind after a scenario, or writes a root anywhere other than the requested base, the isolated temporary directory or the system temporary directory. Invariants: INV-TRANSPORT-001.

#### Scenario: Critical errors are caught by the gates

- **WHEN** any of these errors is introduced
- **THEN** `bun test apps/core/src/transport/socket-root.test.ts apps/core/src/transport/native.test.ts apps/core/src/transport/bind.test.ts` or the production-source diff check fails
