import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const TAURI_DIR = path.resolve(import.meta.dir, "../src-tauri");
const FORBIDDEN_PLUGIN_PREFIXES = ["shell:", "fs:", "process:", "opener:", "http:", "dialog:"];
const ALLOWED_PERMISSIONS = new Set(["core:default"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function permissionId(entry: unknown): string {
  if (typeof entry === "string") return entry;
  if (isRecord(entry) && typeof entry["identifier"] === "string") {
    return entry["identifier"];
  }
  return JSON.stringify(entry);
}

function auditCapabilities(raw: unknown): string[] {
  const errors: string[] = [];
  const permissions = isRecord(raw) && Array.isArray(raw["permissions"]) ? raw["permissions"] : [];
  for (const entry of permissions) {
    const id = permissionId(entry);
    if (FORBIDDEN_PLUGIN_PREFIXES.some((prefix) => id.startsWith(prefix))) {
      errors.push(`forbidden capability permission: ${id}`);
    } else if (!ALLOWED_PERMISSIONS.has(id)) {
      errors.push(`unexpected capability permission: ${id}`);
    }
  }
  return errors;
}

function parseCsp(csp: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const [directive, ...sources] = trimmed.split(/\s+/);
    if (directive !== undefined) map.set(directive, sources);
  }
  return map;
}

function auditCsp(csp: string | null | undefined): string[] {
  if (typeof csp !== "string" || csp.trim().length === 0) {
    return ["CSP is missing or empty"];
  }
  const directives = parseCsp(csp);
  const errors: string[] = [];
  const connectSrc = directives.get("connect-src");
  if (connectSrc === undefined) {
    errors.push("CSP is missing connect-src");
  } else {
    const sorted = [...connectSrc].toSorted();
    if (sorted.length !== 2 || sorted[0] !== "'self'" || sorted[1] !== "ipc:") {
      errors.push(`connect-src must be strictly "'self' ipc:", got: ${connectSrc.join(" ")}`);
    }
  }
  const scriptSrc = directives.get("script-src");
  if (scriptSrc === undefined || scriptSrc.length !== 1 || scriptSrc[0] !== "'self'") {
    errors.push(`script-src must be strictly "'self'", got: ${scriptSrc?.join(" ") ?? "(missing)"}`);
  }
  const defaultSrc = directives.get("default-src");
  if (defaultSrc === undefined || defaultSrc.length !== 1 || defaultSrc[0] !== "'self'") {
    errors.push(`default-src must be strictly "'self'", got: ${defaultSrc?.join(" ") ?? "(missing)"}`);
  }
  return errors;
}

describe("Tauri capabilities and CSP audit", () => {
  test("all capability files grant only allowed permissions", () => {
    const capDir = path.join(TAURI_DIR, "capabilities");
    const files = readdirSync(capDir).filter((name) => name.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const doc: unknown = JSON.parse(readFileSync(path.join(capDir, file), "utf8"));
      expect(auditCapabilities(doc)).toEqual([]);
    }
  });

  test("tauri.conf.json restricts connect-src to 'self' ipc: and script-src to 'self'", () => {
    const conf: unknown = JSON.parse(readFileSync(path.join(TAURI_DIR, "tauri.conf.json"), "utf8"));
    const app = isRecord(conf) && isRecord(conf["app"]) ? conf["app"] : undefined;
    const security = app !== undefined && isRecord(app["security"]) ? app["security"] : undefined;
    const csp = security !== undefined && typeof security["csp"] === "string" ? security["csp"] : undefined;
    expect(auditCsp(csp)).toEqual([]);
  });

  test.each([["shell:allow-execute"], ["fs:default"], ["process:allow-exit"], ["opener:default"]])(
    "audit rejects forbidden capability %s",
    (perm) => {
      expect(auditCapabilities({ permissions: ["core:default", perm] })).toEqual([
        `forbidden capability permission: ${perm}`,
      ]);
    },
  );

  test("audit rejects extra connect-src origins", () => {
    const bad = "default-src 'self'; script-src 'self'; connect-src 'self' ipc: https://example.com";
    expect(auditCsp(bad).length).toBe(1);
  });
});
