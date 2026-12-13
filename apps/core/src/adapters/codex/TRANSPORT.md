# Codex stdio transport

Task 2.1 of `adapter-codex`, step 06. First-hand wire sources are S1's `src/codex-client.ts`
and S4's `src/codex-client.ts`. The envelope format is newline-delimited JSON without `jsonrpc`.

`CodexTransport` consumes C2's `WritePort`, `EffectContext` and `SessionIdentity`, plus the protocol's
`FrameDecoder` and injected `Scheduler`. It never spawns a process. The lane host supplies stdout
bytes and write acceptance; it owns journaling, redaction before persistence, current claim/lease
fencing and process shutdown. The dialect layer supplies generated method parameters and validates
method-specific responses. This envelope decoder does not replace the missing pinned schema.

## Ordering and identity

- `initialize()` registers numeric ID 0 before offering bytes to the host. It waits for both the
  host receipt and the matching response, then writes `initialized`. Readiness follows acceptance
  of that notification. Failure or EOF prevents operational requests.
- Separate maps track client responses and server requests. Method/id presence determines direction;
  numeric `0` and string `"0"` remain distinct. Item IDs never participate in RPC routing.
- Client IDs cannot be reused in one connection. The pending maps are limited to 1,024 entries;
  after 100,000 client IDs a fresh connection is required. Duplicate unresolved server IDs are a
  protocol error. Journal-offset deduplication belongs before this stream boundary.
- `respond()` reserves one server request before writing. A second reply cannot race or retry it.
  `resolveServer()` invalidates an observed resolved/cleared request. The injected write port must
  still check current send preconditions at the final write; a transport reservation is not consent.
- A local receipt is only `accepted_locally`. It neither acknowledges an approval nor proves a
  turn completed. Durable request correlation and answer/clear evidence belong to tasks 3.1/3.2.

## Failure containment

UTF-8 is decoded only after a full line, using fatal decoding. Batched lines and arbitrary chunk
boundaries are supported. The default per-frame limit is C0's lane limit (16 MiB); inbound and
outbound limits match. Malformed/oversized frames close the endpoint without echoing bytes.
EOF with a partial line is an explicit error. All pending RPCs and writes settle on close.

RPC and write waits use the injected scheduler (default 60 seconds). These are transport bounds,
not approval expiry deadlines. No timeout authorizes a resend. Unknown-request handling and its
separate 1,000 ms bound are implemented by the dialect, not by the RPC response table.

Remote error messages/data, thrown write exceptions and stderr are omitted from diagnostics;
only fixed error codes leave this layer. Unknown method names are not printed. The outbound
allowlist excludes config reads/writes/imports, shell commands, steering, forks and rollback.
Unknown notifications are handed to the dialect for bounded handling and isolation checks.

`submit` exposes separate `written` and `response` promises. C2 `send` uses the first for local
acceptance; the second retains the RPC lifetime and timeout. A response cannot imply terminal
execution. `JournalRpc` supplies the original journal source for both successful and rejected RPCs,
and registers server IDs before invoking observers that may immediately decline a request.

## Verification

```sh
bun test apps/core/src/adapters/codex/transport.test.ts --randomize --rerun-each 10
```

Result: **30 cases × 10 repetitions = 300 passed, 0 failed**, seed `3113561394`. C2's
`RecordingWritePort`, `HeldWritePort`, `VirtualScheduler` and fixture loader supply deterministic
ports. Three versioned fixtures cover initialize success, remote error, and simultaneous typed IDs
in both directions; unit cases also check pre-init refusal, split/batched UTF-8, malformed/oversized
frames, EOF, late write receipts, initialized-write refusal, forbidden methods and secret omission.
All eight forbidden-method cases write zero bytes beyond the handshake.

Fixtures are explicitly **synthetic**, derived from S1/S4 envelope evidence. Their fingerprint
`synthetic-s1-s4-envelope-v1` is not a claim of generated-schema or real-agent certification.
The captured schema is now covered by task 1.2. Task 1.3's integration review and the authorized
real-contract gate remain separate and incomplete.
