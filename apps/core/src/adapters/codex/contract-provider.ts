import { isPlainObject } from "@talktalk/protocol";

import { CODEX_HOSTS } from "../../lanes/proxy/proxy.ts";
import type { ContractConnection } from "./contract-host.ts";
import type { Envelope } from "./envelope.ts";
import type { ConfigReadParams } from "./generated/v2/ConfigReadParams.ts";

const ID = "contract:provider";
const authOverrides = ["env_key", "auth", "gateway_oauth", "experimental_bearer_token", "aws", "credential_file"];
const providerFields = [
  "name",
  "requires_openai_auth",
  "wire_api",
  "supports_websockets",
  "base_url",
  "model_catalog_url",
  "usage_url",
  ...authOverrides,
  "http_headers",
  "env_http_headers",
];
function allowedEndpoint(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    CODEX_HOSTS.some((host) => host === url.hostname)
  );
}
function noAuthHeaders(value: unknown): boolean {
  return (
    value == null ||
    (isPlainObject(value) &&
      !Object.keys(value).some((key) => /^(authorization|proxy-authorization|api-key|x-api-key|cookie)$/i.test(key)))
  );
}

// The provider ID stays volatile, solely to bind the subsequent thread and settings to this check.
export class ProviderProjection {
  #selected: string | undefined;
  matches(value: unknown): boolean {
    return this.#selected !== undefined && value === this.#selected;
  }
  project(frame: Record<string, unknown>): Record<string, unknown> | undefined {
    const result = frame["result"];
    const hasConfig = isPlainObject(result) && ("config" in result || "origins" in result || "layers" in result);
    if (frame["id"] !== ID) return hasConfig ? { contractGap: "unexpected_config" } : undefined;
    if ("method" in frame && !("result" in frame || "error" in frame)) return undefined;
    this.#selected = undefined;
    const fields: string[] = [];
    const reply = (accepted: boolean) => ({ id: ID, result: { accepted, fields } });
    if (
      "method" in frame ||
      "error" in frame ||
      !isPlainObject(result) ||
      // rust-v0.177.3 v2/config.rs:409 skips None despite the required ts-rs field.
      (Object.hasOwn(result, "layers") && result["layers"] !== null) ||
      !isPlainObject(result["config"])
    )
      return reply(false);
    const config = result["config"];
    const id = config["model_provider"] ?? "openai";
    if (typeof id !== "string" || !id || !Object.hasOwn(config, "model_provider")) return reply(false);
    fields.push("model_provider");
    const providers = config["model_providers"];
    if (providers != null && !isPlainObject(providers)) return reply(false);
    const selected = providers != null && Object.hasOwn(providers, id) ? providers[id] : undefined;
    if (selected !== undefined && !isPlainObject(selected)) return reply(false);
    const entry = selected ?? {};
    for (const key of providerFields) if (entry[key] != null) fields.push(key);
    for (const key of ["openai_base_url", "chatgpt_base_url"]) if (config[key] != null) fields.push(key);
    if (
      entry["base_url"] != null ||
      config["openai_base_url"] != null ||
      !allowedEndpoint(config["chatgpt_base_url"]) ||
      !allowedEndpoint(entry["model_catalog_url"]) ||
      !allowedEndpoint(entry["usage_url"]) ||
      authOverrides.some((key) => entry[key] != null) ||
      !noAuthHeaders(entry["http_headers"]) ||
      !noAuthHeaders(entry["env_http_headers"]) ||
      (id !== "openai" &&
        (entry["name"] !== "OpenAI" || entry["requires_openai_auth"] !== true || entry["wire_api"] !== "responses"))
    )
      return reply(false);
    this.#selected = id;
    return reply(true);
  }
}

/** Contract-only exception. Never enable config/read in the adapter's transport allowlist. */
export class ContractProviderProbe {
  readonly #result = Promise.withResolvers<boolean>();
  #state: "new" | "pending" | "done" = "new";

  consume(frame: Envelope): boolean {
    if (frame.kind !== "response" && frame.kind !== "error") return false;
    if (frame.id === ID) {
      if (this.#state !== "pending") throw new Error("contract_unexpected_provider_reply");
      this.#state = "done";
      this.#result.resolve(
        frame.kind === "response" && isPlainObject(frame.result) && frame.result["accepted"] === true,
      );
      return true;
    }
    if (frame.kind === "response" && isPlainObject(frame.result)) {
      const result = frame.result;
      const account = result["account"],
        thread = result["thread"];
      if ("account" in result && (!isPlainObject(account) || account["type"] !== "chatgpt"))
        throw new Error("contract_auth_refused");
      if (
        "thread" in result &&
        (!isPlainObject(thread) || thread["modelProvider"] !== true || result["modelProvider"] !== true)
      )
        throw new Error("contract_provider_drift");
    }
    return false;
  }
  abort(): void {
    this.#result.resolve(false);
  }
  async verify(connection: ContractConnection, cwd: string): Promise<boolean> {
    if (this.#state !== "new") return false;
    this.#state = "pending";
    const params: ConfigReadParams = { includeLayers: false, cwd };
    const line = JSON.stringify({ method: "config/read", id: ID, params });
    const timeout = Promise.withResolvers<boolean>();
    const cancel = connection.scheduler.after(60_000, () => timeout.resolve(false));
    try {
      const verified = connection.write
        .write(line, connection.effect())
        .then((receipt) => (receipt.written ? this.#result.promise : false));
      return await Promise.race([verified, timeout.promise]);
    } finally {
      this.#state = "done";
      cancel();
    }
  }
}
