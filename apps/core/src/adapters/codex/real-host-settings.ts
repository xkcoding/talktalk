import { isPlainObject } from "@talktalk/protocol";

import type { ProviderProjection } from "./contract-provider.ts";

const method = "thread/settings/updated";
type Verify = (params: unknown) => Record<string, boolean>;

/** Compare before C7 persistence. Only matching snapshots survive until ordered live
 * delivery to the same gate. Neither replayed flags nor missing evidence can pass it. */
export class ContractSettings {
  readonly #provider: ProviderProjection;
  readonly #pending: { journal: string; wire: string }[] = [];
  #verify: Verify | undefined;
  constructor(provider: ProviderProjection) {
    this.#provider = provider;
  }
  install(verify: Verify | undefined): void {
    this.#pending.length = 0;
    this.#verify = verify;
  }
  project(frame: Record<string, unknown>): string {
    const input = frame["params"];
    let params: unknown;
    let flags: Record<string, boolean> = { shape: false };
    if (
      this.#verify &&
      isPlainObject(input) &&
      isPlainObject(input["threadSettings"]) &&
      this.#pending.length < 64 &&
      Object.keys(frame).every((key) => {
        // ServerNotificationEnvelope flattens this timestamp alongside method and params.
        // It grants no authority. Only the local write receipt orders policy transitions.
        const value = frame[key];
        if (key === "emittedAtMs") return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
        return key === "method" || key === "params" || (key === "jsonrpc" && value === "2.0");
      })
    ) {
      // The thread response projects this same provider comparison to a boolean.
      const settings = input["threadSettings"];
      const modelProvider = this.#provider.matches(settings["modelProvider"]);
      params = { ...input, threadSettings: { ...settings, modelProvider } };
      flags = this.#verify(params);
      flags["modelProvider"] = flags["modelProvider"] === true && modelProvider;
    }
    const journal = JSON.stringify({ method, params: { contractSettings: flags } });
    if (Object.values(flags).every(Boolean)) this.#pending.push({ journal, wire: JSON.stringify({ method, params }) });
    return journal;
  }
  deliver(text: string): string | undefined {
    if (!text.includes("contractSettings")) return undefined;
    const frame: unknown = JSON.parse(text);
    if (!isPlainObject(frame) || frame["method"] !== method || "id" in frame) return undefined;
    if (this.#pending[0]?.journal === text) return this.#pending.shift()?.wire;
    return JSON.stringify({ method, params: {} });
  }
}
