import { isPlainObject } from "@talktalk/protocol";

import { refuse, type Capabilities, type OpResult, type SessionIdentity } from "../contract.ts";
import type { AskForApproval } from "./generated/v2/AskForApproval.ts";
import type { ThreadResumeParams } from "./generated/v2/ThreadResumeParams.ts";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams.ts";
import type { TurnStartParams } from "./generated/v2/TurnStartParams.ts";
import type { LaunchContext } from "./launch.ts";

const GRANULAR = ["sandbox_approval", "rules", "skill_approval", "request_permissions", "mcp_elicitations"] as const;
function approval(value: unknown): AskForApproval | undefined {
  if (value === "untrusted" || value === "on-request" || value === "never") return value;
  if (!isPlainObject(value) || Object.keys(value).length !== 1 || !isPlainObject(value["granular"])) return undefined;
  const rules = value["granular"];
  if (Object.keys(rules).length !== GRANULAR.length || !GRANULAR.every((key) => typeof rules[key] === "boolean"))
    return undefined;
  return {
    granular: {
      sandbox_approval: rules["sandbox_approval"] === true,
      rules: rules["rules"] === true,
      skill_approval: rules["skill_approval"] === true,
      request_permissions: rules["request_permissions"] === true,
      mcp_elicitations: rules["mcp_elicitations"] === true,
    },
  };
}

/** A mandate supplies policy; this adapter validates representability, never authorizes it. */
export class CodexPolicy {
  readonly cwd: string;
  readonly #approval: AskForApproval;
  private constructor(cwd: string, policy: AskForApproval) {
    this.cwd = cwd;
    this.#approval = policy;
  }

  static from(identity: SessionIdentity, profile: LaunchContext["profile"], value: unknown): OpResult<CodexPolicy> {
    if (
      !profile.validated ||
      profile.laneId !== identity.laneId ||
      profile.connEpoch !== identity.connEpoch ||
      !profile.agentRealPath.startsWith("/")
    )
      return refuse("not_ready", "validated_lane_profile_required");
    if (
      !isPlainObject(value) ||
      typeof value["cwd"] !== "string" ||
      !value["cwd"].startsWith("/") ||
      Object.keys(value).some((key) => !["cwd", "approvalPolicy", "sandbox", "sandboxPolicy"].includes(key))
    )
      return refuse("unsupported", "unsupported_mandate_fields");
    const policy = approval(value["approvalPolicy"]);
    if (policy === undefined) return refuse("unsupported", "unsupported_approval_policy");
    if (Object.hasOwn(value, "sandbox") && value["sandbox"] !== "read-only")
      return refuse("unsupported", "unsupported_thread_sandbox");
    if (Object.hasOwn(value, "sandboxPolicy")) {
      const sandbox = value["sandboxPolicy"];
      if (
        !isPlainObject(sandbox) ||
        sandbox["type"] !== "externalSandbox" ||
        sandbox["networkAccess"] !== "restricted" ||
        Object.keys(sandbox).length !== 2
      )
        return refuse("unsupported", "unsupported_turn_sandbox");
    }
    return { ok: true, value: new CodexPolicy(value["cwd"], policy) };
  }

  thread(): ThreadStartParams {
    return {
      cwd: this.cwd,
      approvalPolicy: structuredClone(this.#approval),
      approvalsReviewer: "user",
      sandbox: "read-only",
    };
  }
  capabilities(base: Capabilities): Capabilities {
    const rules = typeof this.#approval === "object" ? this.#approval.granular : undefined;
    if (this.#approval !== "never" && rules === undefined) return structuredClone(base);
    const command = rules !== undefined && (rules.sandbox_approval || rules.rules);
    return {
      ...base,
      approvalCoverage: {
        ...base.approvalCoverage,
        exec: command ? "gated" : "not_gated",
        write: command ? "gated" : "not_gated",
        network: command ? "gated" : "not_gated",
        sandbox_widen: rules?.request_permissions ? "gated" : "not_gated",
      },
    };
  }
  resume(threadId: string): ThreadResumeParams {
    return { ...this.thread(), threadId };
  }
  turn(threadId: string, text: string): TurnStartParams {
    return {
      threadId,
      cwd: this.cwd,
      approvalPolicy: structuredClone(this.#approval),
      approvalsReviewer: "user",
      sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
      input: [{ type: "text", text, text_elements: [] }],
    };
  }

  matchesResponse(response: Record<string, unknown>): boolean {
    const parsed = approval(response["approvalPolicy"]);
    const sandbox = response["sandbox"];
    return (
      response["cwd"] === this.cwd &&
      response["approvalsReviewer"] === "user" &&
      parsed !== undefined &&
      JSON.stringify(parsed) === JSON.stringify(this.#approval) &&
      isPlainObject(sandbox) &&
      sandbox["type"] === "readOnly" &&
      typeof sandbox["networkAccess"] === "boolean"
    );
  }
}
