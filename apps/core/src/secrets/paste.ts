import type { Scheduler } from "../../../../packages/protocol/src/client/ports.ts";
import {
  failure,
  success,
  type CredentialRef,
  type KeychainPort,
  type OwnerConfirmation,
  type Result,
} from "./keychain-port.ts";
import { Redactor, type SafeResult } from "./redaction.ts";
import { SecretValue } from "./secret-value.ts";

export const OFFER_LIFETIME_MS = 5 * 60 * 1000;
export interface PastePorts {
  readonly keychain: KeychainPort;
  readonly redactor: Redactor;
  readonly now: () => number;
  readonly scheduler: Scheduler;
  /** Unique within this process and across restarts; the offer itself is never persisted. */
  readonly nextId: () => string;
  readonly isOwner: (connection: string) => boolean;
  /** Ordinary message sink. This callback receives only already-redacted text. */
  readonly persistMessage: (text: string) => void;
}
interface Pending {
  readonly value: SecretValue;
  readonly connection: string;
  readonly expires: number;
  cancel: () => void;
}
export interface SaveConfirmation {
  readonly confirmationId: string;
  readonly confirmed: boolean;
  readonly connection: string;
  readonly offerId: string;
  readonly operation: "create" | "replace";
  readonly ref: CredentialRef;
}
export interface PasteResult {
  readonly message: string;
  readonly offerIds: readonly string[];
}

/** Lives only in the dedicated owner input context, never in a journal or replayable command. */
export class PasteOffers {
  #ports: PastePorts;
  #pending = new Map<string, Pending>();
  #closed = false;

  constructor(ports: PastePorts) {
    this.#ports = ports;
  }

  #owner(connection: string): boolean {
    try {
      return !this.#closed && this.#ports.isOwner(connection);
    } catch {
      return false;
    }
  }

  submit(connection: string, text: string): SafeResult<PasteResult> {
    if (!this.#owner(connection)) return { ok: false, code: "malformed_input" };
    const created: string[] = [];
    try {
      const safe = this.#ports.redactor.text(text);
      const spans = this.#ports.redactor.spans(text);
      if (spans.length + this.#pending.size > 32) return { ok: false, code: "redaction_limit" };
      for (const span of spans) {
        const id = this.#ports.nextId();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || this.#pending.has(id)) throw new Error("offer_id_invalid");
        // Assignment quotes are syntax, not part of the entered value.
        const match = text.slice(span.start, span.end).trim();
        const content =
          (match.startsWith('"') && match.endsWith('"')) || (match.startsWith("'") && match.endsWith("'"))
            ? match.slice(1, -1)
            : match;
        const pending: Pending = {
          value: SecretValue.fromText(content),
          connection,
          expires: this.#ports.now() + OFFER_LIFETIME_MS,
          cancel: () => {},
        };
        this.#pending.set(id, pending);
        created.push(id);
        pending.cancel = this.#ports.scheduler.after(OFFER_LIFETIME_MS, () => this.#drop(id));
      }
      this.#ports.persistMessage(safe);
      return { ok: true, value: { message: safe, offerIds: created } };
    } catch {
      for (const id of created) this.#drop(id);
      return { ok: false, code: "malformed_input" };
    }
  }

  #get(connection: string, id: string): Pending | undefined {
    if (!this.#owner(connection)) return undefined;
    const pending = this.#pending.get(id);
    if (!pending || pending.connection !== connection) return undefined;
    if (this.#ports.now() >= pending.expires) {
      this.#drop(id);
      return undefined;
    }
    return pending;
  }

  save(confirmation: SaveConfirmation): Result<void> {
    const pending = this.#get(confirmation.connection, confirmation.offerId);
    if (!pending || !confirmation.confirmed || !["create", "replace"].includes(confirmation.operation))
      return failure("not_permitted");
    try {
      const context: OwnerConfirmation = { kind: "owner", confirmationId: confirmation.confirmationId };
      return confirmation.operation === "create"
        ? this.#ports.keychain.create(confirmation.ref, pending.value, context)
        : this.#ports.keychain.replace(confirmation.ref, pending.value, context);
    } catch {
      return failure("uncertain");
    } finally {
      this.#drop(confirmation.offerId);
    } // No value replay after any attempted save.
  }

  /** Trusted local UI callback only; no return value may be forwarded to ordinary history. */
  inspectLocal(connection: string, id: string, inspect: (bytes: Uint8Array) => void): Result<void> {
    const pending = this.#get(connection, id);
    if (!pending) return failure("not_permitted");
    try {
      pending.value.use(inspect);
      return success(undefined);
    } catch {
      return failure("unavailable");
    }
  }

  cancel(connection: string, id: string): void {
    if (this.#pending.get(id)?.connection === connection) this.#drop(id);
  }
  disconnect(connection: string): void {
    for (const [id, pending] of this.#pending) if (pending.connection === connection) this.#drop(id);
  }
  #drop(id: string): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    pending.value.dispose();
    pending.cancel();
  }
  dispose(): void {
    this.#closed = true;
    for (const id of this.#pending.keys()) this.#drop(id);
  }
  toJSON(): never {
    throw new Error("paste_context_serialization_forbidden");
  }
}
