# Core transport

Owner endpoint: `<control>/run/core.sock`. Trusted lane-host endpoint:
`<control>/run/lanes.sock`. Neither is the per-lane `tt.sock` (C7 owns that).
There is no TCP listener or fallback. The shell reaches the owner endpoint through
the Rust bridge; the WebView never receives the owner token.

`bindEndpoint` consumes C6's held-singleton capability. `owns` must remain true
until listener shutdown. `stale` must establish both app ownership and endpoint
death; failed/ambiguous connection probes are insufficient. Existing live sockets,
non-sockets, symlinks, foreign ownership and permissive modes fail closed. Control
and run directories are 0700; sockets are 0600. Absolute canonical UTF-8 paths must
be at most 103 bytes (plus NUL). Symlink ancestors are rejected; supply a resolved
control path. The listener factory receives only a Unix path. Shutdown removes only
the inode that this binding created.

Startup failures are `BindError.code`; show repair guidance in C6 without logging
underlying exception payloads. Unsafe existing paths are never chmod-repaired.
`nativeBindIO` brackets the synchronous listener creation in a restrictive umask
and restores it even when binding fails. Native server and peer checks are wired
by transport's server adapter; C6/C16 retain startup/composition ownership.

`serveEndpoint` connects the binding, kernel peer adapter, ingress, subscriptions,
receipts and optional presence sink. `nativeListener` binds an AF_UNIX descriptor
and transfers it to Bun's Node event loop without giving that listener a pathname;
this prevents runtime shutdown from unlinking a replacement. Node write backpressure
means bytes were accepted, so subscription delivery pauses until `drain` without
resending that frame. Native acceptance and its isolation limits are recorded in
`ACCEPTANCE.md`; current follow-up verification is in [ROUND3.md](ROUND3.md).

## Native test socket roots

Set `TT_TEST_SOCKET_ROOT` to an absolute path to an existing directory. Invalid
paths and creation errors stop the test. If the variable is empty or unset, or
the resolved directory exceeds the socket budget, tests try the isolated
`os.tmpdir()` and then `/private/tmp`. Each scenario gets a fresh 0700
directory named `.tp` plus six random ASCII letters or digits. The probe checks the entire name,
and the test removes the directory even if the scenario fails.

`/.tpXXXXXX/run/lanes.sock` adds 25 bytes, leaving **78 UTF-8 bytes** for the
resolved base. The production limit is unchanged. `endpointPath` rejects paths
of 104 bytes or more.

## Authentication registration

Call `registerTransport(registry)` before opening the store. `HelperRegistry.put`
is a trusted C7/C16 spawn-time operation: provide the lane/task/attempt/generation,
kernel host PID/UID, expiry, and `tokenVerifier("helper", rawToken)`. Generate the
32-byte raw token via `newToken(ports.random)` and pass it only in memory to the
trusted host. The private record kind uses `internal.transport.helpers` for read-only snapshots
and committed revocation notifications; C0 rejects that topic on every wire endpoint. Terminal task transitions
delete matching registrations in the same transaction; explicit replacement and
`revoke` notify active sessions. Authenticator also rechecks authority on ingress.

`OwnerTokenFile.load` creates the control file atomically or reads its existing
0600 regular file without following symlinks. Normal restart reuses it. Explicit
rotation calls `rotate`, then `Authenticator.rotateOwner` with the new value;
the latter closes active owner sessions. Verifier comparisons use fixed-width
constant-time comparison, with separate owner/helper domains. No hello payload or
token is a log record. An invalid peer/token is always the same public rejection.

`macPeerAPI` uses checked `getpeereid`, `LOCAL_PEERPID`, and S4's
`sandbox_check(pid, NULL, 0)` classification; unknown, failed or changing peer
identity rejects. The syscall fake matrix is not native acceptance. Task 3.1
separately verifies real kernel peers and cites the real S4 sandbox evidence.

## Durable commands and snapshots

Register domain handlers with `CommandReceipts.register`. Handlers receive the
store transaction context and must enforce the current domain authorization and
preconditions. Ingress derives `actor: owner` from the authenticated connection.
The store fingerprints canonical name/args/actor, commits the receipt, changes and
outbox atomically, and publishes committed changes before `run` returns a wire
result. Closing a connection cannot cancel this commit. Resubmitting the same ID
returns its original `seq/at` with `duplicate: true`; different intent conflicts.
No transport path executes or resends an outbox effect. `credential.set` cannot be
registered here: C16 composes its separate nonpersistent credential handoff.

`projection` flattens validated state rows; record owners provide explicit row and
tombstone projections, including derived rows such as attention counters. Multiple
rows may share a seq. `SnapshotStream` uses change identities, preserves the cut,
and sends bounded chunks ending with `chunk.last`. `Subscriptions` owns connection
and subscription generations; resetting starts a fresh view and fences the old
callbacks. Dynamic task topics map to base store topics and are filtered by row
membership. Incomplete snapshots remain client-side pending state until reconnect.
Slow consumers exceeding 1024 changes or 8 MiB receive `unavailable` with
`details.resnapshotRequired: true` and must start a fresh complete snapshot.

Ingress accepts one read at a time; producers must await `receive`. The native
server pauses reads until that promise settles. Decoding proceeds in 64 KiB pieces
and awaits ordered observation handlers. Only asks run independently; non-ask tt
operations share the per-lane serial queue with journals, write results and exit.
Calls are keyed by lane/callId with at most 32 unsettled hooks per lane across
reconnects. The third lane-hook argument is an AbortSignal: close, takeover and
call timeout abort it. Queued old work is removed; running work retains its slot
until settlement, even if it ignores abort. An in-flight duplicate receives
conflict without another invocation. C7 honors cancellation and checks the
supplied connection guard before durable work after an await. A coalesced read is never treated as a flood
merely because it contains more than 64 valid frames. A producer that ignores
backpressure receives `ingress_backpressure` before its extra read is accepted.

Each native endpoint exposes a bounded `rejections.snapshot()` diagnostic view
for C6/C16. It retains at most 128 structured refusals with server timestamp,
connection id, endpoint and error code. Raw frames, claimed lane tuples, tokens,
arguments and exception text never enter these records or the wire projection.

Refusals also append rate-limited, redacted store audits under
`transport.rejected` (entity id = endpoint). Bursts aggregate by endpoint/code;
the ring cannot erase committed entries. C6 awaits `endpoint.rejections.flush()`
after stopping endpoints and before closing the store. `auditFailed` exposes
persistence failure. The current aggregation tail can be lost on a crash;
already-committed audit entries survive. Connection saturation uses the local
`connection_limit` diagnostic code, distinct from authentication failure.
