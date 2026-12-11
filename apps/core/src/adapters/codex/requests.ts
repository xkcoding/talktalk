import { isPlainObject, type Clock, type RequestKey } from "@talktalk/protocol";

import {
  refuse,
  requestKeyOf,
  type AgentEvent,
  type OpResult,
  type SessionIdentity,
  type SourceRef,
} from "../contract.ts";
import { wireId, type Redact, type EventBody } from "./content-events.ts";
import type { Envelope } from "./envelope.ts";
import { validJournalSource } from "./journal-rpc.ts";
import { actionDetails, APPROVAL_METHODS, decisionList, requestContext } from "./request-context.ts";
import { endRequests } from "./request-ending.ts";
import { requestObservation, resolutionEvent } from "./request-observations.ts";
import { validRequestState } from "./request-restore.ts";
import {
  itemKey,
  sameSession,
  type ApprovalMethod,
  type ObservedItem,
  type RequestEntry,
  type RequestSnapshot,
  type RequestStore,
} from "./request-state.ts";
import { structuredRequest, questionEvent, QUESTION_METHOD, PERMISSION_METHOD } from "./structured-requests.ts";

interface RequestOptions {
  readonly identity: SessionIdentity;
  readonly clock: Clock;
  readonly store: RequestStore;
  readonly redact: Redact;
  readonly onEvent: (event: AgentEvent) => void;
}

function validSnapshot(snapshot: RequestSnapshot, identity: SessionIdentity): boolean {
  if (
    !sameSession(snapshot.identity, identity) ||
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 0 ||
    !Number.isSafeInteger(snapshot.journalOffset) ||
    snapshot.journalOffset < -1 ||
    snapshot.requests.length > 10_000 ||
    snapshot.items.length > 4096
  )
    return false;
  const keys = new Set<RequestKey>();
  const effects = new Set<string>();
  for (const entry of snapshot.requests) {
    const keyed = requestKeyOf(entry.request);
    if (
      !validRequestState(entry, identity) ||
      !keyed.ok ||
      keyed.value !== entry.requestKey ||
      entry.request.laneId !== identity.laneId ||
      entry.request.connEpoch !== identity.connEpoch ||
      keys.has(entry.requestKey) ||
      !wireId(entry.threadId) ||
      !wireId(entry.turnId) ||
      !Number.isSafeInteger(entry.requestVersion) ||
      entry.requestVersion < 1 ||
      !validJournalSource(entry.openedAt, identity)
    )
      return false;
    keys.add(entry.requestKey);
    for (const refused of entry.refusedEffects ?? []) {
      if (typeof refused !== "string" || effects.has(refused)) return false;
      effects.add(refused);
    }
    if (entry.effect !== undefined) {
      if (effects.has(entry.effect.outboxId)) return false;
      effects.add(entry.effect.outboxId);
    }
  }
  return new Set(snapshot.items.map(itemKey)).size === snapshot.items.length;
}

/** Serialize journal processing, and make durable mapping + event publication one store operation. */
export class CodexRequests {
  readonly #options: RequestOptions;
  #snapshot: RequestSnapshot;
  #tail: Promise<void> = Promise.resolve();
  #blocked = false;
  readonly #writing = new Set<string>();
  writing(key: RequestKey, active: boolean): void {
    if (active) this.#writing.add(key);
    else this.#writing.delete(key);
  }
  private constructor(options: RequestOptions, snapshot: RequestSnapshot) {
    this.#options = { ...options, identity: structuredClone(options.identity) };
    this.#snapshot = structuredClone(snapshot);
  }

  static async open(options: RequestOptions): Promise<OpResult<CodexRequests>> {
    try {
      const snapshot = (await options.store.load(options.identity)) ?? {
        identity: options.identity,
        revision: 0,
        journalOffset: -1,
        requests: [],
        items: [],
      };
      if (!validSnapshot(snapshot, options.identity)) return refuse("invalid_origin", "request_snapshot_mismatch");
      const book = new CodexRequests(options, snapshot);
      for (const entry of snapshot.requests) {
        if (entry.state !== "sending" || entry.resolvedAt === undefined) continue;
        const recovered = await book.transition(
          entry.requestKey,
          entry.requestVersion,
          (current) => ({ ok: true, value: { ...current, state: "ambiguous" } }),
          resolutionEvent,
        );
        if (!recovered.ok) return recovered;
      }
      return { ok: true, value: book };
    } catch {
      return refuse("not_ready", "request_store_load_failed");
    }
  }

  snapshot(): RequestSnapshot {
    return structuredClone(this.#snapshot);
  }
  lookup(key: RequestKey): RequestEntry | undefined {
    const entry = this.#snapshot.requests.find((request) => request.requestKey === key);
    return entry === undefined ? undefined : structuredClone(entry);
  }

  /** Internal response handoff: serialize a version-fenced transition with journal commits. */
  transition(
    key: RequestKey,
    version: number,
    update: (entry: RequestEntry) => OpResult<RequestEntry>,
    eventsFor: (entry: RequestEntry) => readonly EventBody[] = () => [],
  ): Promise<OpResult<RequestEntry>> {
    const result = this.#tail.then(async (): Promise<OpResult<RequestEntry>> => {
      if (this.#blocked || this.#snapshot.ended) return refuse("not_ready", "request_store_blocked", key);
      const index = this.#snapshot.requests.findIndex((entry) => entry.requestKey === key),
        entry = this.#snapshot.requests[index];
      if (entry === undefined || entry.requestVersion !== version)
        return refuse("invalid_origin", "request_version_mismatch", key);
      try {
        const updated = update(structuredClone(entry));
        if (!updated.ok) return updated;
        const nextEntry = { ...updated.value, requestVersion: version + 1 };
        const requests = [...this.#snapshot.requests];
        requests[index] = nextEntry;
        const committed = await this.#commit(
          { ...this.#snapshot, revision: this.#snapshot.revision + 1, requests },
          eventsFor(nextEntry).map((body) =>
            Object.assign({}, body, {
              origin: this.#options.identity,
              observedAt: this.#options.clock.now(),
              source: nextEntry.resolvedAt ?? nextEntry.openedAt,
            }),
          ),
        );
        return committed.ok ? { ok: true, value: structuredClone(nextEntry) } : committed;
      } catch {
        return this.#block(refuse("not_ready", "request_commit_unknown"));
      }
    });
    this.#tail = result.then(() => undefined);
    return result;
  }

  end(): Promise<OpResult<readonly AgentEvent[]>> {
    const result = this.#tail.then(async () => {
      if (this.#snapshot.ended) return { ok: true as const, value: [] };
      const source: SourceRef = {
        kind: "exit",
        laneId: this.#options.identity.laneId,
        connEpoch: this.#options.identity.connEpoch,
      };
      const { next: endedSnapshot, events } = endRequests(this.#snapshot, source, this.#options.clock);
      try {
        const committed = await this.#commit(endedSnapshot, events);
        return committed;
      } catch {
        return this.#block(refuse("not_ready", "request_end_commit_unknown"));
      }
    });
    this.#tail = result.then(() => undefined);
    return result;
  }

  consume(envelope: Envelope, source: SourceRef): Promise<OpResult<readonly AgentEvent[]>> {
    // Snapshot mutable caller objects before another queued journal record can observe them.
    const frame = structuredClone(envelope),
      origin = structuredClone(source);
    const result = this.#tail.then(() => this.#consume(frame, origin));
    this.#tail = result.then(() => undefined);
    return result;
  }

  async #consume(envelope: Envelope, source: SourceRef): Promise<OpResult<readonly AgentEvent[]>> {
    if (this.#blocked || this.#snapshot.ended) return refuse("not_ready", "request_store_blocked");
    if (!validJournalSource(source, this.#options.identity)) return refuse("invalid_origin", "request_source_mismatch");
    if (source.journalOffset <= this.#snapshot.journalOffset) return { ok: true, value: [] };
    try {
      const requests = [...this.#snapshot.requests],
        items = [...this.#snapshot.items];
      const events: AgentEvent[] = [];
      const observation = requestObservation(requests, envelope, source, this.#options.identity, this.#writing);
      if (!observation.ok) return this.#block(observation);
      for (const body of observation.value)
        events.push({ ...body, origin: this.#options.identity, observedAt: this.#options.clock.now(), source });
      if (envelope.kind === "notification" && envelope.method === "item/started") {
        const parsed = this.#item(envelope.params);
        if (!parsed.ok) return this.#block(parsed);
        if (parsed.value !== undefined) {
          const observed = parsed.value;
          const found = items.find((item) => itemKey(item) === itemKey(observed));
          if (found !== undefined && JSON.stringify(found) !== JSON.stringify(parsed.value))
            return this.#block(refuse("protocol_error", "item_context_conflict"));
          if (found === undefined) items.push(parsed.value);
        }
      }
      if (envelope.kind === "request" && APPROVAL_METHODS.some((method) => method === envelope.method)) {
        const method = APPROVAL_METHODS.find((candidate) => candidate === envelope.method);
        if (method === undefined) return this.#block(refuse("unsupported", "request_method_unknown"));
        const parsed = this.#request(envelope, method, items, source);
        if (!parsed.ok) return this.#block(parsed);
        if (parsed.value !== undefined) {
          const entry = parsed.value;
          const old = requests.find((request) => request.requestKey === entry.requestKey);
          if (old !== undefined) {
            if (
              old.method !== entry.method ||
              old.threadId !== entry.threadId ||
              old.turnId !== entry.turnId ||
              old.itemId !== entry.itemId ||
              JSON.stringify(old.context.request) !== JSON.stringify(entry.context.request) ||
              JSON.stringify(old.availableDecisions) !== JSON.stringify(entry.availableDecisions) ||
              JSON.stringify(old.permissions) !== JSON.stringify(entry.permissions) ||
              JSON.stringify(old.questions) !== JSON.stringify(entry.questions)
            )
              return this.#block(refuse("protocol_error", "request_id_reused"));
          } else {
            requests.push(entry);
            events.push(this.#opened(entry, source));
          }
        }
      }
      if (requests.length > 10_000 || items.length > 4096)
        return this.#block(refuse("not_ready", "request_mapping_limit"));
      const next: RequestSnapshot = {
        identity: this.#options.identity,
        revision: this.#snapshot.revision + 1,
        journalOffset: source.journalOffset,
        requests,
        items,
      };
      const committed = await this.#commit(next, events);
      return committed;
    } catch {
      return this.#block(refuse("not_ready", "request_commit_unknown"));
    }
  }

  async #commit(next: RequestSnapshot, events: readonly AgentEvent[]): Promise<OpResult<readonly AgentEvent[]>> {
    const committed = await this.#options.store.commit(
      this.#snapshot.revision,
      structuredClone(next),
      structuredClone(events),
    );
    if (!committed) return this.#block(refuse("not_ready", "request_store_conflict"));
    this.#snapshot = next;
    for (const event of events) this.#options.onEvent(structuredClone(event));
    return { ok: true, value: structuredClone(events) };
  }

  #block(result: OpResult<never>): OpResult<never> {
    this.#blocked = true;
    return result;
  }

  #item(params: unknown): OpResult<ObservedItem | undefined> {
    if (!isPlainObject(params)) return { ok: true, value: undefined };
    const item = params["item"];
    if (!isPlainObject(item) || (item["type"] !== "commandExecution" && item["type"] !== "fileChange"))
      return { ok: true, value: undefined };
    if (!wireId(params["threadId"]) || !wireId(params["turnId"]) || !wireId(item["id"]))
      return refuse("protocol_error", "item_identity_invalid");
    const safe = actionDetails(item, this.#options.redact);
    return {
      ok: true,
      value: {
        threadId: params["threadId"],
        turnId: params["turnId"],
        itemId: item["id"],
        kind: item["type"],
        ...safe,
      },
    };
  }

  #request(
    envelope: Extract<Envelope, { kind: "request" }>,
    method: ApprovalMethod,
    items: readonly ObservedItem[],
    source: SourceRef,
  ): OpResult<RequestEntry | undefined> {
    const params = envelope.params;
    if (!isPlainObject(params)) return refuse("protocol_error", "request_params_invalid");
    if (!wireId(params["threadId"]) || !wireId(params["turnId"]))
      return refuse("protocol_error", "request_identity_missing");
    const request = {
      laneId: this.#options.identity.laneId,
      connEpoch: this.#options.identity.connEpoch,
      rpcId: envelope.id,
    };
    const keyed = requestKeyOf(request);
    if (!keyed.ok) return keyed;
    const threadId = params["threadId"],
      turnId = params["turnId"],
      itemId = params["itemId"];
    const observed = wireId(itemId)
      ? items.find((item) => itemKey(item) === itemKey({ threadId, turnId, itemId }))
      : undefined;
    let redacted = false;
    const extra = structuredRequest(method, params, (text) => {
      const safe = this.#options.redact(text);
      redacted ||= safe !== text;
      return safe;
    });
    const context = requestContext(method, params, observed, this.#options.redact);
    return {
      ok: true,
      value: {
        ...extra,
        requestKey: keyed.value,
        request,
        threadId,
        turnId,
        ...(wireId(itemId) ? { itemId } : {}),
        ...(wireId(params["approvalId"]) ? { approvalId: params["approvalId"] } : {}),
        method,
        requestVersion: 1,
        state: "open",
        context: redacted
          ? { ...context, redacted: true, problems: [...context.problems, "context_redacted"] }
          : context,
        ...decisionList(params["availableDecisions"]),
        network: params["networkApprovalContext"] != null,
        openedAt: source,
      },
    };
  }

  #opened(entry: RequestEntry, source: SourceRef): AgentEvent {
    if (entry.method === QUESTION_METHOD)
      return {
        ...questionEvent(entry),
        origin: this.#options.identity,
        observedAt: this.#options.clock.now(),
        source,
        vendor: entry.method,
      };
    const summary = entry.context.request.command ?? entry.context.item?.command;
    return {
      type: "request.opened",
      origin: this.#options.identity,
      observedAt: this.#options.clock.now(),
      source,
      vendor: entry.method,
      requestKey: entry.requestKey,
      request: entry.request,
      method: entry.method,
      kind: "approval",
      threadId: entry.threadId,
      turnId: entry.turnId,
      ...(entry.itemId === undefined ? {} : { itemId: entry.itemId }),
      action: {
        kind: entry.network
          ? "network"
          : entry.method === PERMISSION_METHOD
            ? "sandbox_widen"
            : entry.method === "item/commandExecution/requestApproval"
              ? "exec"
              : "write",
        ...(summary === undefined ? {} : { summary }),
      },
      ...(entry.availableDecisions === undefined ? {} : { availableDecisions: entry.availableDecisions }),
    };
  }
}
