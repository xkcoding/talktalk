# Decision mapping and owner-only inputs

Task 3.3 adds protocol rendering to the task 3.2 response boundary. `decisionPorts` asks the injected C9/C13 authority for the current authorized payload, renders only supported responses, and hands those bytes to the C7 final fence. The current and final gates retain all request/claim/control/mandate/generation checks described in `RESOLUTION.md`. No same-batch authorization, host or store implementation is imported.

## Command, file and network approvals

Ordinary responses contain only `decision: accept` or `decision: decline`. The transport receives the entry's typed JSON-RPC ID. Task grants still authorize each request separately. Session approval, cancel and exec/network policy amendments cannot be emitted. Optional `availableDecisions` constrains accept; malformed lists refuse accept, including malformed amendment alternatives. Decline remains possible regardless of the list.

A core grant cannot accept an incomplete, conflicting or redacted action context. Such context requires an explicit current owner decision. Per-command `additionalPermissions` is parsed and preserved for owner review; it cannot silently ride an ordinary command grant. Permission paths and question display strings are redacted before persistence.

Network authorization matches host, protocol and port exactly. The pinned wire payload has no port: absence is `null`, never the default port for a protocol and never a wildcard. The integration may inject validated port evidence. A known-port grant cannot authorize another or an unknown port. An owner decision for an unknown port must explicitly match that uncertainty. Both owner decisions and grants must acknowledge destination-level release: one upstream approval can release multiple pending accesses to that destination. The adapter still records each RPC request independently and never fabricates decisions for its neighbors.

## Permission subsets

`item/permissions/requestApproval` persists the requested profile and normalizes as `sandbox_widen`. Only owner authorization can produce a subset response, always with `scope: turn`. Owner denial returns an empty permissions object with the same explicit turn scope.

Subsets use exact requested path/list members; the adapter does not guess filesystem or glob containment. Supported entry access can narrow write to read; deny exclusions must remain present. Glob depth is retained exactly, unknown special paths cannot be granted, and network enablement cannot exceed the request. Unsupported/malformed fields and redacted permission profiles refuse widening. Session scope and task-grant authority are rejected even if passed through an untyped integration boundary.

## Structured questions

`item/tool/requestUserInput` publishes `question.asked` with original unique IDs and sanitized question/options text. The persisted mapping retains `isSecret` and `isOther`; `autoResolutionMs` supplies no authorization, timer or product deadline. C13 owns expiry.

Only a current owner answer maps to `{answers: {questionId: {answers: [...]}}}`. The IDs must match the full question set. Fixed options are enforced unless free text is allowed. Late/cleared requests, mismatched IDs and grant-origin answers emit no bytes. Answer content is fetched from the authoritative decision port at send time; the adapter persists only the nonsecret `answers` intent and delivery evidence. Secret answers are never copied into request snapshots or normalized events. The owning host must apply its credential/redaction policy to wire journaling.

MCP elicitation remains an isolation failure, never a normal owner question: the existing isolation gate declines it with the exact request ID, marks isolation broken and requests host stop within its scheduler bound.

## Verification

`bun test apps/core/src/adapters/codex/decisions.test.ts --randomize --rerun-each 10` passed 400/400 executions (40 cases; seed 4246093220). The previous request mapper was temporarily substituted as a negative control and the structured-question case failed: expected `question.asked` with question IDs/options, received `request.opened` as a write approval. The current source was restored immediately. All fixtures and authority/host/store ports are deterministic and in memory. No executable download, Codex process or real contract run occurred.
