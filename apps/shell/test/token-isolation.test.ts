import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const SHELL_DIR = path.resolve(import.meta.dir, "..");
const CAPTURE_FILE = path.join(SHELL_DIR, "src-tauri/tests/fixtures/ipc-capture.json");
const SRC_DIR = path.join(SHELL_DIR, "src");
const DIST_DIR = path.join(SHELL_DIR, "dist");

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("INV-SHELL-001 token and socket isolation", () => {
  test("INV-SHELL-001: Rust bridge captured IPC payloads never contain owner token or socket path", () => {
    expect(existsSync(CAPTURE_FILE)).toBe(true);
    const parsed: unknown = JSON.parse(readFileSync(CAPTURE_FILE, "utf8"));
    expect(isRecord(parsed)).toBe(true);
    if (!isRecord(parsed)) return;

    const forbidden = Array.isArray(parsed["forbiddenSubstrings"])
      ? parsed["forbiddenSubstrings"].filter((v): v is string => typeof v === "string")
      : [];
    const events = Array.isArray(parsed["downstreamEvents"]) ? parsed["downstreamEvents"] : [];
    const errors = Array.isArray(parsed["bridgeErrors"]) ? parsed["bridgeErrors"] : [];

    expect(forbidden.length).toBeGreaterThanOrEqual(3);
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(errors.length).toBeGreaterThanOrEqual(3);

    const payloadText = JSON.stringify({ events, errors });
    for (const needle of forbidden) {
      expect(payloadText).not.toContain(needle);
    }
  });

  test("INV-SHELL-001: frontend sources and production build contain no token, token path, or socket path", () => {
    const parsed: unknown = JSON.parse(readFileSync(CAPTURE_FILE, "utf8"));
    const canary = isRecord(parsed) && typeof parsed["canaryToken"] === "string" ? parsed["canaryToken"] : "";
    expect(canary.length).toBeGreaterThan(0);

    const forbidden = [
      canary,
      "owner.token",
      "core.sock",
      "TALKTALK_CONTROL_DIR",
      ["Library", "Application Support", "talktalk"].join("/"),
    ];

    for (const file of walkFiles(SRC_DIR)) {
      const content = readFileSync(file, "utf8");
      for (const needle of forbidden) {
        expect(content).not.toContain(needle);
      }
    }

    if (existsSync(DIST_DIR)) {
      const builtFiles = walkFiles(DIST_DIR).filter((f) => /\.(?:js|css|html)$/.test(f));
      expect(builtFiles.length).toBeGreaterThan(0);
      for (const file of builtFiles) {
        const content = readFileSync(file, "utf8");
        for (const needle of forbidden) {
          expect(content).not.toContain(needle);
        }
      }
    }
  });
});
