import { createHash } from "node:crypto";

import { isPlainObject } from "@talktalk/protocol";

import type { ThreadSettings } from "./generated/v2/ThreadSettings.ts";
import type { CodexPolicy } from "./policy.ts";

// Compile-time completeness follows the pinned settings schema, including differently named response fields.
const RESPONSE_FIELDS = {
  disabledPluginIds: "disabledPluginIds",
  cwd: "cwd",
  environments: "environments",
  approvalPolicy: "approvalPolicy",
  approvalsReviewer: "approvalsReviewer",
  sandboxPolicy: "sandbox",
  activePermissionProfile: "activePermissionProfile",
  model: "model",
  modelProvider: "modelProvider",
  serviceTier: "serviceTier",
  effort: "reasoningEffort",
  summary: "summary",
  collaborationMode: "collaborationMode",
  multiAgentMode: "multiAgentMode",
  personality: "personality",
} satisfies Record<keyof ThreadSettings, string>;

export interface SettingsCheckpoint {
  readonly thread: string;
  /** null is unknown, distinct from the fingerprint of an explicitly reported null. */
  readonly hashes: Readonly<Record<string, string | null>>;
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isPlainObject(value))
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
function fingerprint(value: unknown): string | null {
  const encoded = JSON.stringify(canonical(value));
  return encoded === undefined ? null : createHash("sha256").update(encoded).digest("hex");
}

/** Response-attested settings only. Notifications never establish their own trusted baseline. */
export class SettingsFence {
  readonly policy: CodexPolicy | undefined;
  #thread: string | undefined;
  #hashes: Record<string, string | null> = {};
  constructor(policy?: CodexPolicy) {
    this.policy = policy;
  }

  bind(thread: string, response?: Record<string, unknown>): void {
    // Live restore already installed the original response baseline before journal catch-up.
    if (response === undefined && this.#thread === thread) return;
    this.#thread = thread;
    this.#hashes = Object.fromEntries(
      Object.entries(RESPONSE_FIELDS).map(([setting, key]) => {
        const value =
          setting === "environments"
            ? isPlainObject(response?.["thread"])
              ? response["thread"]["environments"]
              : undefined
            : response?.[key];
        return [setting, fingerprint(value)];
      }),
    );
  }
  expectTurn(thread: string): void {
    if (thread === this.#thread && this.policy)
      this.#hashes["sandboxPolicy"] = fingerprint(this.policy.turn(thread, "").sandboxPolicy);
  }
  checkpoint(): SettingsCheckpoint | undefined {
    return this.#thread === undefined ? undefined : structuredClone({ thread: this.#thread, hashes: this.#hashes });
  }
  restore(saved: SettingsCheckpoint | undefined, thread: string | undefined): boolean {
    if (
      !saved ||
      saved.thread !== thread ||
      !isPlainObject(saved.hashes) ||
      Object.keys(saved.hashes).length !== Object.keys(RESPONSE_FIELDS).length ||
      Object.keys(RESPONSE_FIELDS).some(
        (key) =>
          !(
            saved.hashes[key] === null ||
            (typeof saved.hashes[key] === "string" && /^[a-f0-9]{64}$/.test(saved.hashes[key]))
          ),
      )
    )
      return false;
    this.#thread = thread;
    this.#hashes = structuredClone(saved.hashes);
    return true;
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
      fingerprint(settings["approvalPolicy"]) !== fingerprint(requested.approvalPolicy) ||
      !(
        settings["environments"] === null ||
        (Array.isArray(settings["environments"]) && settings["environments"].length === 0)
      ) ||
      Object.keys(settings).length !== Object.keys(RESPONSE_FIELDS).length
    )
      return false;
    return Object.keys(RESPONSE_FIELDS).every(
      (key) => this.#hashes[key] != null && this.#hashes[key] === fingerprint(settings[key]),
    );
  }
}
