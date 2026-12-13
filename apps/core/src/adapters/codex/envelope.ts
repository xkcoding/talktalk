import { isPlainObject, type RpcId } from "@talktalk/protocol";

/** Only the RPC envelope is decoded here. Method payloads belong to the pinned dialect layer. */
export type Envelope =
  | { readonly kind: "request"; readonly id: RpcId; readonly method: string; readonly params: unknown }
  | { readonly kind: "notification"; readonly method: string; readonly params: unknown }
  | { readonly kind: "response"; readonly id: RpcId; readonly result: unknown }
  | { readonly kind: "error"; readonly id: RpcId; readonly code: number };

export function validId(value: unknown): value is RpcId {
  return typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));
}

export function decodeEnvelope(line: string): Envelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isPlainObject(value)) return undefined;
  const hasId = Object.hasOwn(value, "id");
  const id = value["id"];
  const method = value["method"];
  const result = Object.hasOwn(value, "result");
  const error = Object.hasOwn(value, "error");
  if (hasId && !validId(id)) return undefined;
  if (Object.hasOwn(value, "method")) {
    if (typeof method !== "string" || method.length === 0 || result || error) return undefined;
    return hasId && validId(id)
      ? { kind: "request", id, method, params: value["params"] }
      : { kind: "notification", method, params: value["params"] };
  }
  if (!validId(id) || result === error) return undefined;
  if (result) return { kind: "response", id, result: value["result"] };
  const detail = value["error"];
  if (!isPlainObject(detail) || !Number.isSafeInteger(detail["code"]) || typeof detail["code"] !== "number") {
    return undefined;
  }
  return { kind: "error", id, code: detail["code"] };
}

/** No config, shell, steering, fork, or rollback methods are exposed by this adapter. */
export const CLIENT_METHODS: ReadonlySet<string> = new Set([
  "account/read",
  "hooks/list",
  "skills/list",
  "mcpServerStatus/list",
  "thread/start",
  "thread/resume",
  "turn/start",
  "turn/interrupt",
  "thread/backgroundTerminals/clean",
]);
