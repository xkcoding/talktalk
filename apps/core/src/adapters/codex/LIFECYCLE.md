# Lifecycle composition

`CodexPolicy` validates the host-supplied mandate against the pinned schema and
the validated lane profile. It emits read-only for thread start/resume and
externalSandbox with restricted network access for every turn, with the
mandate's approval policy and `approvalsReviewer: "user"`. It rejects unknown
mandate fields and unsupported sandbox variants instead of silently dropping
them. This validates representation; authorization remains owned by the core.

`JournalRpc` connects complete host-journal lines to `CodexTransport`. The host
supplies the lane, connection epoch and monotonic journal offset. Another lane
or epoch closes the transport; replayed offsets are ignored. Response sources
are retained only for pending calls. Server request IDs are registered before
observers run, so an immediate isolation decline can address the exact ID.
Use its observer for lifecycle and request projections; transport callbacks
must not dispatch those projections a second time. Arbitrary byte framing is
still transport-owned.

`CodexLifecycle.start` waits for pre-thread isolation, a locally accepted and
validated thread response, and post-thread isolation. `send` reserves the turn
before offering bytes and resolves on host acceptance, independently of the
remote response. Unknown writes remain in the snapshot and cannot be resent.
The response does not complete a turn or close an item. Terminal notifications
preserve completed, failed and interrupted outcomes; open items continue to
block new turns. Message completion is content, never task acceptance.

The host injects C2 identity, clock and event sink, the mandate policy, readiness
and capabilities, and a redactor for projected message/plan text. Command output,
vendor error objects and arbitrary metadata are not projected. Missing usage
counters stay absent; per-turn usage comes from the pinned `tokenUsage.last`,
including `reasoningOutputTokens` mapped to `reasoningTokens`.

Request mapping, decision evidence and recovery compose with this lifecycle in
tasks 3.1–3.4. This component's snapshot has no request entries; the session must
merge the request component's state. Resume parameter construction is available
here, but actual new-process resume and historical-state recovery remain task 3.4.
Do not feed hydrated resume history as live journal notifications.

Verification:

```sh
bun test apps/core/src/adapters/codex/lifecycle.test.ts --randomize --rerun-each 10
```

The three versioned fixtures are synthetic success, failed and interrupted
transcripts. They validate normalized payloads, identity/clock/source metadata,
busy refusal, open items, delayed responses and optional usage fields. No real
Codex session or network executable runs in these tests. The owner's required
real execution and post-resume confinement observations remain task 4.2.
