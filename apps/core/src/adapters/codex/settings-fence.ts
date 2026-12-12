import { isDeepStrictEqual } from "node:util";

import { isPlainObject } from "@talktalk/protocol";

import type { CodexPolicy } from "./policy.ts";

/** Match only the requested policy change; retain observed non-policy settings unchanged. */
export class SettingsFence {
  readonly policy: CodexPolicy | undefined;
  #thread: string | undefined;
  #sandbox: unknown = { type: "readOnly", networkAccess: false };
  #baseline: Record<string, unknown> = {};
  constructor(policy?: CodexPolicy) {
    this.policy = policy;
  }
  bind(thread: string, response?: Record<string, unknown>): void {
    this.#thread = thread;
    if (response) {
      this.#sandbox = structuredClone(response["sandbox"]);
      for (const key of [
        "model",
        "modelProvider",
        "serviceTier",
        "disabledPluginIds",
        "activePermissionProfile",
        "multiAgentMode",
      ])
        if (Object.hasOwn(response, key)) this.#baseline[key] = structuredClone(response[key]);
    }
  }
  expectTurn(thread: string): void {
    if (thread === this.#thread && this.policy) this.#sandbox = this.policy.turn(thread, "").sandboxPolicy;
  }
  matches(params: unknown): boolean {
    if (
      !this.policy ||
      !isPlainObject(params) ||
      params["threadId"] !== this.#thread ||
      !isPlainObject(params["threadSettings"])
    )
      return false;
    const settings = params["threadSettings"],
      requested = this.policy.thread();
    if (
      settings["cwd"] !== requested.cwd ||
      settings["approvalsReviewer"] !== requested.approvalsReviewer ||
      !isDeepStrictEqual(settings["approvalPolicy"], requested.approvalPolicy) ||
      !isDeepStrictEqual(settings["sandboxPolicy"], this.#sandbox) ||
      !(
        settings["environments"] === null ||
        (Array.isArray(settings["environments"]) && settings["environments"].length === 0)
      )
    )
      return false;
    for (const [key, value] of Object.entries(this.#baseline))
      if (!isDeepStrictEqual(settings[key], value)) return false;
    const { sandboxPolicy: _sandbox, ...unchanged } = settings;
    this.#baseline = structuredClone(unchanged);
    return true;
  }
}
