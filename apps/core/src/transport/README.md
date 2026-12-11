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
