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

function localEnvironment(value: unknown, cwd: string): boolean {
  if (value === null) return true;
  if (!Array.isArray(value)) return false;
  if (!value.length) return true;
  const env: unknown = value[0];
  if (value.length !== 1 || !isPlainObject(env) || Object.keys(env).length !== 3) return false;
  const roots = env["runtimeWorkspaceRoots"];
  return (
    env["environmentId"] === "local" &&
    env["cwd"] === cwd &&
    Array.isArray(roots) &&
    roots.every((root) => root === cwd)
  );
}

/** Notifications never establish their own trusted baseline. */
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
  checks(params: unknown): Record<string, boolean> {
    if (!this.policy || !this.#thread || !isPlainObject(params) || !isPlainObject(params["threadSettings"]))
      return { shape: false };
    const settings = params["threadSettings"];
    const requested = this.policy.thread();
    const keys = Object.keys(RESPONSE_FIELDS);
    const checks: Record<string, boolean> = {
      shape:
        Object.keys(params).length === 2 &&
        Object.keys(settings).length === keys.length &&
        keys.every((key) => Object.hasOwn(settings, key)),
      threadId: params["threadId"] === this.#thread,
    };
    for (const key of keys) {
      const expected = this.#hashes[key];
      checks[key] = expected != null && expected === fingerprint(settings[key]);
    }
    checks["cwd"] &&= settings["cwd"] === requested.cwd;
    checks["approvalsReviewer"] &&= settings["approvalsReviewer"] === requested.approvalsReviewer;
    checks["approvalPolicy"] &&= fingerprint(settings["approvalPolicy"]) === fingerprint(requested.approvalPolicy);
    checks["environments"] &&= localEnvironment(settings["environments"], this.policy.cwd);
    checks["multiAgentMode"] &&= settings["multiAgentMode"] === "explicitRequestOnly";
    const sandbox = settings["sandboxPolicy"];
    checks["sandboxPolicy"] &&=
      isPlainObject(sandbox) &&
      Object.keys(sandbox).length === 2 &&
      (sandbox["type"] === "externalSandbox"
        ? sandbox["networkAccess"] === "restricted"
        : sandbox["type"] === "readOnly" && typeof sandbox["networkAccess"] === "boolean");
    const profile = settings["activePermissionProfile"];
    checks["activePermissionProfile"] &&=
      profile === null ||
      (isPlainObject(profile) &&
        Object.keys(profile).length === 2 &&
        typeof profile["id"] === "string" &&
        (profile["extends"] === null || typeof profile["extends"] === "string"));

    // rust-v0.177.3 core/src/session/mod.rs:1072-1086. Never learn instructions from a notice.
    const mode = {
      mode: "default",
      settings: {
        model: settings["model"],
        reasoning_effort: settings["effort"],
        developer_instructions: null,
      },
    };
    checks["collaborationMode"] =
      (this.#hashes["collaborationMode"] === null || checks["collaborationMode"] === true) &&
      fingerprint(settings["collaborationMode"]) === fingerprint(mode);
    // These presentation-only enums have no start/resume counterpart on this pin.
    if (this.#hashes["summary"] === null)
      checks["summary"] = ([null, "auto", "concise", "detailed", "none"] as unknown[]).includes(settings["summary"]);
    if (this.#hashes["personality"] === null)
      checks["personality"] = ([null, "none", "friendly", "pragmatic"] as unknown[]).includes(settings["personality"]);
    return checks;
  }
  matches(params: unknown): boolean {
    return Object.values(this.checks(params)).every(Boolean);
  }
}
