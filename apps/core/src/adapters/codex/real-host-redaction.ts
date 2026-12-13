import { isPlainObject } from "@talktalk/protocol";

import { Redactor, REDACTED } from "../../secrets/redaction.ts";
import { SecretValue } from "../../secrets/secret-value.ts";
import { StreamRedactor } from "../../secrets/stream-redaction.ts";
import type { Redact } from "./content-events.ts";
import { ProviderProjection } from "./contract-provider.ts";
import { ContractDiscovery } from "./real-host-discovery.ts";
import { ContractSettings } from "./real-host-settings.ts";

/** Registered before launch. No secret files, environment inheritance, or credential discovery. */
export function contractRedaction(values: readonly string[], cwd = "") {
  const discovery = new ContractDiscovery(cwd);
  const provider = new ProviderProjection();
  const settings = new ContractSettings(provider);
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
    expectPage: discovery.expectPage.bind(discovery),
    contains: (text: string) => scanner.spans(text).length !== 0,
    settingsVerifier: settings.install.bind(settings),
    delivery: (text: string) => settings.deliver(text) ?? discovery.deliver(text),
    line(text: string): string {
      let frame: unknown;
      try {
        frame = JSON.parse(text);
      } catch {
        return JSON.stringify({ contractGap: "malformed_frame" });
      }
      if (isPlainObject(frame) && frame["method"] === "thread/settings/updated") {
        if (!Object.hasOwn(frame, "id")) return settings.project(frame);
        // A request with this method must still take the unsupported-request reply path.
        frame = { method: frame["method"], id: frame["id"], params: {} };
      }
      if (isPlainObject(frame)) {
        const summary = provider.project(frame);
        if (summary) return JSON.stringify(summary);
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
              if (isPlainObject(thread)) {
                const { instructionSources, ...rest } = result;
                const instructionSourceCount = Array.isArray(instructionSources) ? instructionSources.length : null;
                object = {
                  ...object,
                  result: { ...rest, instructionSourceCount, thread: { ...thread, turns: [], preview: "" } },
                };
              }
            }
          }
        }
        // C7 writes the original request to the agent; its durable copy needs only cursor presence.
        if (method === "mcpServerStatus/list" && isPlainObject(params))
          object = { ...object, params: { ...params, cursor: null, contractCursorPresent: params["cursor"] != null } };
        frame = discovery.project(object);
      }
      const safe = scanner.data(frame);
      return safe.ok
        ? JSON.stringify(safe.value, (key, value: unknown) =>
            key === "modelProvider" ? provider.matches(value) : value,
          )
        : JSON.stringify({ contractGap: "unsafe_frame", redacted: REDACTED });
    },
  };
}
