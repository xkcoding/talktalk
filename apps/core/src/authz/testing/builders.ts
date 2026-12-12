// Test builders with overrides (ADR 0003 §2.4) shared by the authz suites.
import type { Id, IdPrefix } from "@talktalk/protocol";

import type { Capabilities } from "../../adapters/contract.ts";
import type { Action } from "../action.ts";
import {
  instantiateMandate,
  type Grant,
  type GrantMatcher,
  type InstantiateInput,
  type Mandate,
} from "../mandate/model.ts";
import { parseVetted } from "../rules/readonly.ts";
import type { Template, TemplateScopeValue } from "../templates/model.ts";

/** A deterministic protocol id: `<prefix>_` + 26 Crockford characters. */
export const tid = <P extends IdPrefix>(prefix: P, n: number): Id<P> => `${prefix}_${String(n).padStart(26, "0")}`;

export const WORKTREE = "/wt/repo.worktrees/change-g1";
export const AT = "2026-12-10T12:00:00.000Z";

export function scope(overrides: Partial<TemplateScopeValue> = {}): TemplateScopeValue {
  return {
    readPaths: [],
    writePaths: [],
    exec: { allow: [], deny: [] },
    prefixAllowlist: [],
    network: { hosts: [], methods: ["GET"] },
    secrets: [],
    tools: [],
    externalEffects: [],
    ...overrides,
  };
}

export function template(overrides: Partial<Template> = {}): Template {
  return {
    id: tid("template", 1),
    version: 1,
    repoId: tid("repo", 1),
    taskKind: "change",
    scope: scope(),
    budget: { maxTurns: 40, maxFixRounds: 2, wallClockMs: 3_600_000 },
    credentialConfirmation: null,
    ...overrides,
  };
}

export function capabilities(overrides: Partial<Capabilities> = {}): Capabilities {
  return {
    driver: "codex",
    testedVersions: ["0.173.0"],
    resume: true,
    cancel: true,
    structuredQuestions: true,
    approvalCoverage: { exec: "gated", write: "gated", create: "gated", delete: "gated", network: "gated" },
    ownSandbox: "yes",
    outerSandbox: "yes",
    configIsolation: "enforced",
    toolDenialEndsTurn: "no",
    ...overrides,
  };
}

export function instantiateInput(overrides: Partial<InstantiateInput> = {}): InstantiateInput {
  return {
    mandateId: tid("mandate", 1),
    template: template(),
    subject: { kind: "task", id: tid("task", 1) },
    grantedBy: { kind: "owner_action", ref: tid("cmd", 1) },
    intent: "explicit",
    capabilities: capabilities(),
    worktree: WORKTREE,
    expiresAt: null,
    ...overrides,
  };
}

/** A valid version-1 mandate; throws if the overrides break its bounds. */
export function mandate(overrides: Partial<InstantiateInput> = {}, patch: Partial<Mandate> = {}): Mandate {
  const result = instantiateMandate(instantiateInput(overrides));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.mandate, ...patch };
}

export function execAction(argv: readonly string[], overrides: Partial<Action> = {}): Action {
  const readOnly = parseVetted(argv)?.namesFile === false;
  return {
    kind: "exec",
    argv,
    cwd: WORKTREE,
    paths: [],
    interpreter: false,
    contentDigest: null,
    readOnly,
    recursiveRead: false,
    ...overrides,
  };
}

export function networkAction(host: string, port = 443, protocol = "https", method?: string): Action {
  const network = method === undefined ? { host, port, protocol } : { host, port, protocol, method };
  return { kind: "network", argv: [], cwd: WORKTREE, paths: [], network, interpreter: false, contentDigest: null };
}

export function fileAction(kind: "write" | "create" | "delete" | "move", ...paths: string[]): Action {
  return { kind, argv: [], cwd: WORKTREE, paths, interpreter: false, contentDigest: null };
}

export function grant(matcher: GrantMatcher, n = 1): Grant {
  return { id: tid("grant", n), matcher, approvalId: tid("approval", n), createdBy: "owner", at: AT };
}

/** A version-1 mandate with template scope overrides, holding `grants`. */
export const mandateWith = (overrides: Partial<TemplateScopeValue>, grants: readonly Grant[] = []): Mandate =>
  mandate({ template: template({ scope: scope(overrides) }) }, { grants });
