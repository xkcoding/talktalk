import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const TAURI_DIR = path.resolve(import.meta.dir, "../src-tauri");
const FORBIDDEN_PLUGIN_PREFIXES = ["shell:", "fs:", "process:", "opener:", "http:", "dialog:"];
const CORE_PERMISSIONS = ["core:default", "core:window:allow-set-badge-label"];
const APP_PERMISSIONS = [
  "allow-channel-connect",
  "allow-channel-subscribe",
  "allow-channel-command",
  "allow-channel-close",
  "allow-install-or-repair",
  "allow-core-kickstart",
  "allow-stop",
  "allow-update",
  "allow-uninstall",
  "allow-status",
  "allow-detect-path",
  "allow-version-check",
  "allow-daemon-banner",
  "allow-notifier-request",
];
const ALLOWED_PERMISSIONS = new Set([...CORE_PERMISSIONS, ...APP_PERMISSIONS]);

const ACTIVATION = "notifier::activation::register(builder)";

function registersActivationOnBuilder(mainRs: string): boolean {
  const source = mainRs.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, "");
  const start = source.indexOf("tauri::Builder::default()");
  const call = source.indexOf(ACTIVATION);
  const run = source.indexOf("builder.run(");
  return (
    start >= 0 &&
    start < call &&
    call < run &&
    source.lastIndexOf(ACTIVATION) === call &&
    !source.slice(start, call).includes("|") &&
    source.includes(`let builder = ${ACTIVATION};`)
  );
}

function extractRegisteredCommands(mainRs: string): string[] {
  const match = /generate_handler!\s*\[([\s\S]*?)\]/u.exec(mainRs);
  if (match?.[1] === undefined) return [];
  return match[1]
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => entry.split("::").at(-1) ?? entry);
}

function extractManifestCommands(buildRs: string): string[] {
  const match = /AppManifest::new\(\)[\s\S]*?\.commands\(\s*&\[([\s\S]*?)\]\s*\)/u.exec(buildRs);
  if (match?.[1] === undefined) return [];
  return Array.from(match[1].matchAll(/"([a-z0-9_]+)"/gu), (m) => m[1] ?? "").filter((s) => s.length > 0);
}

function commandPermissionId(command: string): string {
  return `allow-${command.replaceAll("_", "-")}`;
}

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

function permissionIds(doc: unknown): string[] {
  return isRecord(doc) && Array.isArray(doc["permissions"]) ? doc["permissions"].map(permissionId) : [];
}

function auditScope(doc: unknown): string[] {
  if (!isRecord(doc)) return ["invalid capability"];
  if ("remote" in doc || doc["local"] !== true) {
    const origin = JSON.stringify({ local: doc["local"], remote: doc["remote"] });
    const ids = permissionIds(doc);
    return (ids.length ? ids : ["capability"]).map((id) => `${id}:invalid origin ${origin}`);
  }
  const webviews = doc["webviews"];
  // A window match would also grant every secondary webview in that window.
  if (!("windows" in doc) && Array.isArray(webviews) && webviews.length === 1 && webviews[0] === "main") return [];
  const match = JSON.stringify({ windows: doc["windows"], webviews });
  return permissionIds(doc).map((id) => `${id}:${match}`);
}

function auditCapabilities(raw: unknown): string[] {
  const errors: string[] = [];
  for (const id of permissionIds(raw)) {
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
  test("registers notification activation on the builder before launch", () => {
    const mainRs = readFileSync(path.join(TAURI_DIR, "src/main.rs"), "utf8");
    expect(registersActivationOnBuilder(mainRs)).toBe(true);
  });

  const builder = "let builder = tauri::Builder::default();";
  const register = `let builder = ${ACTIVATION};`;
  const run = "builder.run(app_context());";
  test.each([
    ["missing", `${builder} ${run}`],
    ["duplicated", `${builder} ${register} ${register} ${run}`],
    ["inside setup", `${builder} builder.setup(|app| { ${register} Ok(()) }); ${run}`],
    ["after run", `${builder} ${run} ${register}`],
    ["before builder", `${register} ${builder} ${run}`],
    ["commented out", `${builder} // ${register}\n${run}`],
  ])("rejects activation registration %s", (_, source) => {
    expect(registersActivationOnBuilder(source)).toBe(false);
  });

  test("all capability files grant only allowed permissions", () => {
    const capDir = path.join(TAURI_DIR, "capabilities");
    const files = readdirSync(capDir).filter((name) => name.endsWith(".json"));
    expect(files.length).toBeGreaterThan(0);
    const granted = new Set<string>();
    for (const file of files) {
      const doc: unknown = JSON.parse(readFileSync(path.join(capDir, file), "utf8"));
      expect(auditCapabilities(doc), file).toEqual([]);
      expect(auditScope(doc), file).toEqual([]);
      const ids = permissionIds(doc);
      if (file === "default.json") {
        for (const id of CORE_PERMISSIONS) expect(ids).toContain(id);
      }
      for (const id of ids) granted.add(id);
    }
    expect(granted).toEqual(ALLOWED_PERMISSIONS);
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

  test("every registered IPC command is declared in build.rs AppManifest and granted only to main webview", () => {
    const mainRs = readFileSync(path.join(TAURI_DIR, "src/main.rs"), "utf8");
    const buildRs = readFileSync(path.join(TAURI_DIR, "build.rs"), "utf8");
    const registered = extractRegisteredCommands(mainRs).toSorted();
    const manifest = extractManifestCommands(buildRs).toSorted();

    expect(new Set([...CORE_PERMISSIONS, ...registered.map(commandPermissionId)])).toEqual(ALLOWED_PERMISSIONS);
    expect(manifest).toEqual(registered);
  });

  test.each(["core:window:default", "core:window:allow-set-badge-count"])("rejects %s", (id) => {
    expect(auditCapabilities({ permissions: [id] })).toEqual([`unexpected capability permission: ${id}`]);
  });

  test.each([{ windows: ["main"] }, { webviews: ["main", "secondary"] }])("rejects badge match %j", (match) => {
    const id = "core:window:allow-set-badge-label";
    expect(auditScope({ ...match, local: true, permissions: [id] })).toEqual([`${id}:${JSON.stringify(match)}`]);
  });

  test.each([
    { local: true, remote: { urls: ["https://*"] } },
    { local: true, remote: null },
    { local: false },
    { local: "true" },
    {},
  ])("rejects a main badge grant without an exclusively local origin %j", (origin) => {
    const id = "core:window:allow-set-badge-label";
    expect(auditScope({ webviews: ["main"], ...origin, permissions: [id] })).toEqual([
      `${id}:invalid origin ${JSON.stringify(origin)}`,
    ]);
  });

  test("audit rejects extra connect-src origins", () => {
    const bad = "default-src 'self'; script-src 'self'; connect-src 'self' ipc: https://example.com";
    expect(auditCsp(bad).length).toBe(1);
  });
});
