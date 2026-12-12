import { isPlainObject } from "@talktalk/protocol";

import { Redactor, REDACTED } from "../../secrets/redaction.ts";
import { SecretValue } from "../../secrets/secret-value.ts";
import { StreamRedactor } from "../../secrets/stream-redaction.ts";
import type { Redact } from "./content-events.ts";

/** Registered before launch. No secret files, environment inheritance, or credential discovery. */
export function contractRedaction(values: readonly string[]) {
  const scanner = new Redactor();
  for (const value of values) {
    const secret = SecretValue.fromText(value);
    scanner.register(secret);
    secret.dispose();
  }
  const redact: Redact = Object.assign((text: string) => scanner.text(text), {
    stream: () => new StreamRedactor(scanner),
  });
  return {
    redact,
    contains: (text: string) => scanner.spans(text).length !== 0,
    line(text: string): string {
      let frame: unknown;
      try {
        frame = JSON.parse(text);
      } catch {
        return JSON.stringify({ contractGap: "malformed_frame" });
      }
      if (isPlainObject(frame)) {
        let object = frame;
        const method = object["method"];
        const params = object["params"];
        // Contract acceptance uses complete items; never retain reconstructable raw delta fragments.
        // A durable gap marker records the omission. This is not a native replay capture of messages.
        if (typeof method === "string" && /\/delta$|Delta$/.test(method) && isPlainObject(params)) {
          object = {
            ...object,
            params: {
              threadId: params["threadId"],
              turnId: params["turnId"],
              itemId: params["itemId"],
              delta: "",
              contractGap: "contract_delta_omitted",
            },
          };
        }
        if (Object.hasOwn(object, "result")) {
          const result = object["result"];
          if (isPlainObject(result)) {
            if (Object.hasOwn(result, "account")) {
              const account = result["account"];
              object = { ...object, result: { account: isPlainObject(account) ? { type: account["type"] } : null } };
            } else if (Object.hasOwn(result, "thread")) {
              const thread = result["thread"];
              if (isPlainObject(thread))
                object = { ...object, result: { ...result, thread: { ...thread, turns: [], preview: "" } } };
            }
          }
        }
        frame = object;
      }
      const safe = scanner.data(frame);
      return safe.ok ? JSON.stringify(safe.value) : JSON.stringify({ contractGap: "unsafe_frame", redacted: REDACTED });
    },
  };
}
