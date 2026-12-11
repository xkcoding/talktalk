// Codex real path pinned at lane start; nested sandbox refused (task 4.3).
import { afterAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

import { shortRoot } from "../testing/core.ts";
import { laneFs } from "../testing/lane-fs.ts";
import { checkSandboxPolicy, pinAgentBinary, type PinPorts } from "./pin.ts";
import { renderProfile } from "./render.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** The stand-in codex is never executed (agent CLIs are blocked in tests): its version is its directory. */
const ports: PinPorts = { realpath: (p) => fs.realpathSync(p), version: (p) => path.basename(path.dirname(p)) };
const ALLOWED = ["0.173.0", "0.174.0"];

describe("agent binary pinned at lane start", () => {
  test("real path: a Homebrew-style upgrade between two lane starts yields two profiles with different pins", () => {
    const root = shortRoot();
    roots.push(root);
    const lane = laneFs(root);
    const link = path.join(root, "bin", "codex");
    const first = pinAgentBinary(link, ALLOWED, ports);
    if (!first.ok) throw new Error(first.reason);
    const before = renderProfile({ ...lane.input, agentRealPath: first.realPath }, ports.realpath);
    lane.installCodex("0.174.0"); // the link now points at another real path
    const second = pinAgentBinary(link, ALLOWED, ports);
    if (!second.ok) throw new Error(second.reason);
    const after = renderProfile({ ...lane.input, agentRealPath: second.realPath }, ports.realpath);
    expect(first.realPath).toBe(path.join(root, "opt", "codex", "0.173.0", "codex"));
    expect(second.realPath).toBe(path.join(root, "opt", "codex", "0.174.0", "codex"));
    if (!before.ok || !after.ok) throw new Error("profile not rendered");
    expect(before.profile).toContain(`(process-path "${first.realPath}")`);
    expect(before.profile).not.toContain(second.realPath);
    expect(after.profile).toContain(`(process-path "${second.realPath}")`);
    expect(after.profile).not.toContain(`"${first.realPath}"`);
  });

  test("real path: an unresolvable binary or an unpinned version yields no pin", () => {
    const root = shortRoot();
    roots.push(root);
    laneFs(root).installCodex("0.180.0");
    expect(pinAgentBinary(path.join(root, "bin", "missing"), ALLOWED, ports)).toEqual({
      ok: false,
      reason: `agent binary ${path.join(root, "bin", "missing")} does not resolve`,
    });
    expect(pinAgentBinary(path.join(root, "bin", "codex"), ALLOWED, ports)).toEqual({
      ok: false,
      reason: "agent version 0.180.0 is neither pinned nor opted in",
    });
  });
});

describe("outer profile is the only Seatbelt layer", () => {
  test.each(["workspaceWrite", "readOnly", "dangerFullAccess"])("nested: Codex policy %s is refused", (policy) => {
    const verdict = checkSandboxPolicy(policy);
    expect(verdict.ok ? "accepted" : verdict.reason).toContain("unsupported nested sandbox");
  });

  test("nested: externalSandbox is the accepted policy", () => {
    expect(checkSandboxPolicy("externalSandbox")).toEqual({ ok: true });
  });
});
