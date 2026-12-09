// Deterministic synthetic agent-workbench transcript.

export type ToolItem = { cmd: string; out: string; ok: boolean };
export type Msg =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "assistant"; bot: string; md: string; streaming: boolean }
  | { id: string; kind: "tools"; bot: string; title: string; items: ToolItem[] }
  | { id: string; kind: "approval"; bot: string; command: string; reason: string; state: "pending" | "allowed" | "denied" };

export const BOTS = ["Planner", "Coder", "Reviewer"] as const;

let seed = 0x5eed;
export function rand(): number {
  // mulberry32
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)]!;

const SENTENCES = [
  "The lane finished its verification step and the diff is ready for review.",
  "I traced the failure to a race between the watcher and the session restore path.",
  "Splitting the adapter keeps the per-agent dialect code behind one capability interface.",
  "The approval request carries the exact command, the working directory, and the reason.",
  "We should keep the projection and the outbox in the same SQLite transaction.",
  "Streaming tokens are coalesced once per animation frame before React sees them.",
  "The reviewer flagged two edge cases around cancelled turns and resumed sessions.",
  "Autoscroll stays pinned to the bottom until the user scrolls up on purpose.",
  "Each tool call group collapses by default so the transcript stays scannable.",
  "The scheduler retries with exponential backoff and records why a job was skipped.",
];

const CODE: Array<[string, string]> = [
  ["ts", `export async function dispatch(change: ChangeId, agent: AgentKind): Promise<Lane> {\n  const lane = await lanes.create({ change, agent, worktree: await git.worktree(change) });\n  lane.on("approval", (req) => approvals.enqueue(lane.id, req));\n  lane.on("exit", (code) => code === 0 ? verify(lane) : fail(lane, code));\n  return lane;\n}`],
  ["rust", `#[tauri::command]\nfn report(name: String, data: serde_json::Value) -> Result<(), String> {\n    let path = out_dir().join(format!("{name}.json"));\n    std::fs::write(&path, serde_json::to_vec_pretty(&data).map_err(|e| e.to_string())?)\n        .map_err(|e| e.to_string())\n}`],
  ["bash", `openspec validate --all --strict\nbun test --coverage\ngit worktree add ../lane-42 -b lane/42-add-scheduler\ncodesign --verify --strict --verbose=2 talktalk.app`],
  ["json", `{\n  "lane": "42",\n  "agent": "codex",\n  "state": "awaiting_approval",\n  "request": { "cmd": "rm -rf build/", "cwd": "/repo", "reason": "clean stale output" }\n}`],
  ["python", `def coalesce(tokens, frame_ms=8.3):\n    buf, last = [], 0.0\n    for t, tok in tokens:\n        buf.append(tok)\n        if t - last >= frame_ms:\n            yield "".join(buf)\n            buf, last = [], t\n    if buf:\n        yield "".join(buf)`],
  ["diff", `- const timeout = 30_000\n+ const timeout = config.lane.timeoutMs ?? 30_000\n  export function watch(lane: Lane) {\n-   setInterval(poll, 1000)\n+   return subscribe(lane.events, onEvent)\n  }`],
];

function para(n: number): string {
  return Array.from({ length: n }, () => pick(SENTENCES)).join(" ");
}

function table(): string {
  const rows = Array.from({ length: 3 + Math.floor(rand() * 4) }, (_, i) =>
    `| lane-${40 + i} | ${pick(["codex", "claude", "agy", "omp"])} | ${pick(["running", "verifying", "awaiting approval", "merged"])} | ${Math.floor(rand() * 900)} ms |`,
  );
  return `| Lane | Agent | State | p95 |\n|---|---|---|---|\n${rows.join("\n")}`;
}

export function assistantMarkdown(): string {
  const parts: string[] = [];
  parts.push(para(2 + Math.floor(rand() * 3)));
  const r = rand();
  if (r < 0.45) {
    const [lang, src] = pick(CODE);
    parts.push("```" + lang + "\n" + src + "\n```");
  }
  if (rand() < 0.3) parts.push(table());
  if (rand() < 0.4) parts.push(["- **Verify:** `bun test` passes", "- **Risk:** resumed sessions", "- **Next:** open the draft PR"].join("\n"));
  if (rand() < 0.5) parts.push(para(1 + Math.floor(rand() * 2)));
  return parts.join("\n\n");
}

/** A long markdown document used as the token source for a streaming reply. */
export function streamingDocument(): string {
  const parts: string[] = [];
  for (let i = 0; i < 4; i++) {
    parts.push(`### Step ${i + 1}`);
    parts.push(para(3));
    const [lang, src] = pick(CODE);
    parts.push("```" + lang + "\n" + src + "\n```");
    if (i % 2 === 1) parts.push(table());
  }
  return parts.join("\n\n");
}

/** Split markdown into ~token-sized chunks (words, keeping whitespace and newlines). */
export function tokenize(md: string): string[] {
  return md.match(/\s*\S{1,6}|\s+/g) ?? [];
}

function toolItems(): ToolItem[] {
  const cmds = ["rg -n 'approval' src/", "bun test lanes", "git diff --stat", "openspec validate --strict", "cat src/core/lane.ts", "codex app-server generate-ts"];
  return Array.from({ length: 2 + Math.floor(rand() * 5) }, () => ({
    cmd: pick(cmds),
    out: Array.from({ length: 2 + Math.floor(rand() * 6) }, () => `  ${pick(SENTENCES).slice(0, 60)}`).join("\n"),
    ok: rand() > 0.15,
  }));
}

let nextId = 0;
export const newId = (p: string) => `${p}-${nextId++}`;

export function makeAssistant(bot: string, md: string, streaming = false): Msg {
  return { id: newId("a"), kind: "assistant", bot, md, streaming };
}
export function makeTools(bot: string): Msg {
  const items = toolItems();
  return { id: newId("t"), kind: "tools", bot, title: `Ran ${items.length} tools`, items };
}

export function generateTranscript(n: number): Msg[] {
  const out: Msg[] = [];
  while (out.length < n) {
    out.push({ id: newId("u"), kind: "user", text: para(1) });
    const bot = pick(BOTS);
    out.push(makeAssistant(bot, assistantMarkdown()));
    out.push(makeTools(bot));
    out.push(makeAssistant(pick(BOTS), assistantMarkdown()));
    if (rand() < 0.35) {
      out.push({
        id: newId("p"), kind: "approval", bot,
        command: pick(["rm -rf build/", "git push origin lane/42", "bun add zod", "codesign -s - talktalk.app"]),
        reason: pick(SENTENCES),
        state: pick(["pending", "allowed", "denied"] as const),
      });
    }
  }
  return out;
}
