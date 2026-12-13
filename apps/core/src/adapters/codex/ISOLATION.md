# Launch and runtime isolation

`launch.ts` constructs argv for the S4 recipe. The injected inspector runs
`mcp list --json` under the same validated lane profile and explicit environment
as the subsequent app-server. It returns an in-memory result only. Unknown
transports, malformed names and failed inventory queries refuse readiness.
Original MCP commands, URLs, environment values and headers never enter argv
or diagnostics. The host remains responsible for the outer sandbox and for
preserving the authorized owner login context.

After initialize/initialized, `IsolationGate.beforeThread()` queries account
readiness without token refresh, then checks hooks and every MCP status page.
After the thread start/resume response, `afterThread(threadId)` repeats the
isolation check against that thread. `ready` becomes true only after both checks.
The lifecycle layer must check it before every turn. A failed check requests
host shutdown and permanently fences this gate; a fresh connection needs a
fresh gate.

Feed every incoming request and notification through `observe` before normal
lifecycle handling. Hook starts/completions, MCP item starts/completions and
MCP progress permanently fence the gate and request host shutdown. An MCP
elicitation is declined on its exact typed request ID with the pinned response
shape. The decline port must use the transport and a current host-fenced effect
context. Stop is requested after its result, exception or a 1000 ms bound on the
injected scheduler. An unknown write is never retried. Late readiness query
results cannot reopen a broken gate. Stop callbacks enqueue host shutdown and
must return immediately; they do not wait for process exit.

Verification:

```sh
bun test apps/core/src/adapters/codex/isolation.test.ts --randomize --rerun-each 10
```

These are deterministic tests of launch arguments, injected query responses,
state transitions and host-write refusal. Synthetic user/project/plugin
sentinels prove that the original executable metadata is replaced in argv;
they do not prove that a real agent never executes a sentinel. No real agent,
credential file or network is accessed. Startup/runtime process isolation and
retained real login still require task 4.2 in the authorized lane sandbox.
