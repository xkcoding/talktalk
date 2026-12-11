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

## Authentication registration

Call `registerTransport(registry)` before opening the store. `HelperRegistry.put`
is a trusted C7/C16 spawn-time operation: provide the lane/task/attempt/generation,
kernel host PID/UID, expiry, and `tokenVerifier("helper", rawToken)`. Generate the
32-byte raw token via `newToken(ports.random)` and pass it only in memory to the
trusted host. The private record kind has no topic. Terminal task transitions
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
