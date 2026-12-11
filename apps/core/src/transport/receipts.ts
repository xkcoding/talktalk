import {
  COMMANDS,
  errorFrom,
  isPlainObject,
  type CommandId,
  type CommandName,
  type CoreFrame,
  type DecodedCommand,
} from "@talktalk/protocol";

import { failure, toWireError } from "../store/errors.ts";
import type { Store } from "../store/store.ts";
import type { Handler, JsonValue } from "../store/types.ts";
import type { Principal } from "./auth.ts";

/** Decoded optional fields may be undefined; canonical persisted JSON omits those fields. */
function json(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(json);
  if (isPlainObject(value))
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, json(v)]),
    );
  throw new Error("invalid_json");
}

/** Domains register their own current precondition/authorization checks; transport grants no mandate. */
export class CommandReceipts {
  readonly #store: Store;
  readonly #safe: (value: unknown) => boolean;
  readonly #handlers = new Map<CommandName, Handler<JsonValue>>();
  constructor(store: Store, safe: (value: unknown) => boolean) {
    this.#store = store;
    this.#safe = safe;
  }

  register(name: CommandName, handler: Handler<JsonValue>): void {
    if (name === "credential.set" || this.#handlers.has(name)) throw new Error("command_registration_refused");
    this.#handlers.set(name, handler);
  }

  async run(
    actor: Extract<Principal, { kind: "owner" }>,
    commandId: CommandId,
    command: DecodedCommand,
  ): Promise<CoreFrame> {
    const refused = (code: "not_permitted" | "unavailable" | "internal"): CoreFrame => ({
      type: "result",
      commandId,
      ok: false,
      error: errorFrom(code, code),
    });
    try {
      if (actor.kind !== "owner" || command.name === "credential.set" || !this.#safe(command))
        return refused("not_permitted");
      const handler = this.#handlers.get(command.name);
      if (!handler) return refused("unavailable");
      const outcome = await this.#store.commit(
        { commandId, name: command.name, args: json(command.args), actor: "owner" },
        (ctx) => {
          const decision = handler(ctx);
          if (!this.#safe(decision)) return { reject: failure("not_permitted", "unsafe_command_result") };
          if (!("reject" in decision) && !COMMANDS[command.name].value.decode(decision.result).ok)
            return { reject: failure("internal", "invalid_command_result") };
          return decision;
        },
      );
      // COMMIT, post-commit publication and durable receipt creation all precede this result.
      if (!outcome.ok) {
        const error = toWireError(outcome.error);
        return this.#safe(error) ? { type: "result", commandId, ok: false, error } : refused("internal");
      }
      if (!COMMANDS[command.name].value.decode(outcome.value).ok || !this.#safe(outcome.value))
        return refused("internal");
      return {
        type: "result",
        commandId,
        ok: true,
        value: outcome.value,
        receipt: { commandId, ...outcome.receipt, duplicate: outcome.duplicate },
      };
    } catch {
      return refused("internal");
    }
  }
}
