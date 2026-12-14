import { decisionPorts } from "../../../adapters/codex/decisions.ts";
import { decodeEnvelope } from "../../../adapters/codex/envelope.ts";
import type { RequestSnapshot } from "../../../adapters/codex/request-state.ts";
import { CodexRequests } from "../../../adapters/codex/requests.ts";
import { CodexResolution } from "../../../adapters/codex/resolution.ts";
import type { SessionIdentity } from "../../../adapters/contract.ts";
import { mandate, tid } from "../../../authz/testing/builders.ts";
import { Redactor } from "../../../secrets/redaction.ts";
import type { Store } from "../../../store/store.ts";
import { written } from "../ack/journal.ts";
import { authorize } from "../answer/authority.ts";
import type { Connection } from "../delivery/failure.ts";
import { apply } from "../testing/fixture.ts";

export async function lane(store: Store, n: number) {
  const identity: SessionIdentity = {
    taskId: tid("task", n),
    attemptId: tid("attempt", n),
    instanceId: tid("agent", n),
    generation: 1,
    laneId: tid("lane", n),
    connEpoch: 1,
  };
  const changeId = "sample-" + n;
  await apply(store, () => ({
    changes: [
      {
        op: "insert",
        entity: "task",
        id: identity.taskId,
        state: "running",
        decider: "owner",
        fields: {
          ...identity,
          agent: "Codex",
          changeId,
          controlVersion: 1,
          mandate: mandate({ subject: { kind: "task", id: identity.taskId }, mandateId: tid("mandate", n) }),
        },
      },
    ],
  }));
  let saved: RequestSnapshot | undefined;
  const redactor = new Redactor();
  const opened = await CodexRequests.open({
    identity,
    clock: store.ports.clock,
    redact: (t) => redactor.text(t),
    store: {
      async load() {
        return saved;
      },
      async commit(revision, next) {
        if (revision !== (saved?.revision ?? 0)) return false;
        saved = next;
        return true;
      },
    },
    onEvent: () => {},
  });
  if (!opened.ok) throw Error("C8 book unavailable");
  const book = opened.value;
  const source = (journalOffset: number) => ({
    kind: "journal" as const,
    laneId: identity.laneId,
    connEpoch: identity.connEpoch,
    journalOffset,
  });
  let offset = 0;
  const writes: unknown[] = [];
  const resolution = new CodexResolution(
    book,
    identity,
    decisionPorts({
      current: async (e, c) => (await authorize(store, e, c)).ok,
      authorize: (e, c) => authorize(store, e, c),
      async write(entry, ctx, result) {
        const { outboxId, claimEpoch } = ctx;
        writes.push({ id: entry.request.rpcId, result });
        return {
          written: true,
          evidence: {
            requestKey: entry.requestKey,
            outboxId,
            claimEpoch,
            requestVersion: entry.requestVersion,
            source: source(offset),
          },
        };
      },
    }),
  );
  const session: NonNullable<ReturnType<Connection>> = {
    identity,
    snapshot: () => ({
      state: "turn_active",
      openItems: [],
      openRequests: book
        .snapshot()
        .requests.filter((r) => r.state === "open")
        .map((r) => r.requestKey),
      inFlight: [],
    }),
    async respond(answer, ctx) {
      const key = answer.requestKey,
        entry = book.lookup(key);
      if (!entry) throw Error("wrong lane");
      const q = await resolution.queue(
        key,
        entry.requestVersion,
        answer.kind === "answers" ? "answers" : answer.decision,
        ctx,
      );
      return q.ok ? resolution.send(key, q.value.requestVersion) : q;
    },
  };
  return {
    identity,
    session,
    changeId,
    book,
    writes,
    async read(frame: unknown, ordinal: number) {
      const envelope = decodeEnvelope(JSON.stringify(frame));
      if (!envelope) throw Error("bad replay envelope");
      offset = ordinal + 1;
      const events = await book.consume(envelope, source(ordinal));
      if (!events.ok) throw Error(JSON.stringify(events.refusal));
      return events.value;
    },
    async journal(key: Parameters<typeof book.lookup>[0]) {
      const evidence = book.lookup(key)?.writeEvidence;
      if (!evidence || evidence.source.kind !== "journal") throw Error("missing C8 write evidence");
      const { journalOffset } = evidence.source;
      return apply(store, (ctx) =>
        written(ctx, identity, {
          offset: journalOffset,
          connEpoch: 1,
          outboxId: evidence.outboxId,
          claimEpoch: evidence.claimEpoch,
        }),
      );
    },
  };
}
