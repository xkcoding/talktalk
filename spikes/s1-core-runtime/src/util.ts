// Shared helpers for the S1 spike: evidence logging, throwaway workspaces, binary lookup.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export type CheckResult = {
  check: string;
  pass: boolean;
  steps: Record<string, boolean | string | number>;
  notes: string[];
};

const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
let evidenceDir = process.env.S1_EVIDENCE_DIR ?? join(process.cwd(), "evidence", runStamp);

export function setEvidenceDir(dir: string) {
  evidenceDir = dir;
}

export function evidencePath(name: string) {
  mkdirSync(evidenceDir, { recursive: true });
  return join(evidenceDir, name);
}

/** Truncate long strings so logs stay readable and never dump whole transcripts. */
export function clip(value: unknown, max = 400): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  if (s === undefined) return String(value);
  return s.length > max ? `${s.slice(0, max)}…(+${s.length - max})` : s;
}

export function makeLogger(check: string) {
  const file = evidencePath(`${check}.log`);
  const t0 = performance.now();
  return (event: string, data?: unknown) => {
    const ms = Math.round(performance.now() - t0);
    const line = `[${String(ms).padStart(6)}ms] ${check} ${event}${data === undefined ? "" : " " + clip(data)}`;
    console.log(line);
    appendFileSync(file, line + "\n");
  };
}

export function writeResult(result: CheckResult) {
  appendFileSync(evidencePath("results.jsonl"), JSON.stringify(result) + "\n");
}

/** Fresh throwaway workspace under /tmp; never the repo or home dir. */
export function makeWorkspace(tag: string): { dir: string; cleanup: () => void } {
  const base = existsSync("/tmp") ? "/private/tmp" : tmpdir();
  const dir = mkdtempSync(join(base, `talktalk-s1-ws-${tag}-`));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Resolve an executable on PATH (plus well-known user bin dirs, since a LaunchAgent PATH is minimal). */
export function which(cmd: string): string {
  const home = process.env.HOME ?? "";
  const extra = [join(home, ".local/bin"), join(home, ".bun/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const dirs = [...(process.env.PATH ?? "").split(":"), ...extra];
  for (const d of dirs) {
    if (!d) continue;
    const p = join(d, cmd);
    if (existsSync(p)) return p;
  }
  throw new Error(`executable not found: ${cmd}`);
}

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms: ${label}`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
