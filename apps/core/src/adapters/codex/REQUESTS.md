# Durable request identity

`CodexRequests` projects command/file/permission approvals and structured questions independently of item
observations. A request key always uses lane, connection epoch and the typed
JSON-RPC ID. `itemId` and `approvalId` remain details; multiple requests for one
item are independent. Item-start observations persist context but open no
approval. Missing item context is recorded explicitly. Conflicting item and
request fields are preserved separately for owner review, never silently merged.

The injected `RequestStore` must atomically commit three things under its
expected-revision check: the request/item snapshot, journal cursor, and normalized
events. A false return means the CAS did not commit. A rejected promise leaves
the outcome unknown; this book blocks and never retries. A fresh book can load
the committed snapshot and replay subsequent host journal entries. The owning
store must scope load/CAS by the complete session identity and persist events
durably, not just return them from the call.

The event callback runs only after that transaction succeeds and is a delivery
notification, not the durable event record. If the core dies between commit and
callback, its existing event log supplies the committed event. Replaying the
same journal offset creates no second request/event. Loading another epoch,
generation, instance or attempt is rejected; a new connection cannot inherit
answerable requests from the old one. Concurrent deliveries serialize without
polling, and a stale core reader loses the CAS instead of overwriting new data.

The caller injects a redactor before data reaches persistence or display. Only
documented action fields are retained; arbitrary environment/header/error
metadata is omitted. Redacted fields, missing details and conflicts are marked
in `context.problems`. They cannot justify automatic authorization. Network
context retains host/protocol without inventing a port. Invalid decision lists
remain invalid rather than becoming an unrestricted accept list.

Verification:

```sh
bun test apps/core/src/adapters/codex/requests.test.ts --randomize --rerun-each 10
```

Tests use a deterministic in-memory atomic store, C2 identities/clocks, journal
replay, held commits and before/after-commit failures. They perform no filesystem,
network or real-agent I/O. Resolution and host-write evidence are task 3.2;
permission/question mapping and authorized wire decisions are task 3.3. C13/C7
must implement these store/fencing obligations; this module imports neither
same-batch implementation nor a persistence framework.
