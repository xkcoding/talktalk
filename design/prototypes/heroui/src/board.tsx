/* Palette board: every palette as a tile (`?set=warm`: warm-ink and its orange-red variants only), the conversation's key area (owner bubble, assistant reply
 * with code, the approval card, risk tiers, the composer) in light and dark side by side.
 * Each half is a HeroUI theme scope: `class="light|dark"` + `data-theme` on the panel. */
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Avatar, Chip, Typography } from "@heroui/react";
import { Globe, Key, Shield, TrashBin } from "@gravity-ui/icons";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import "./radius";
import "./index.css";
import { ApprovalCard, Dock, md } from "./App";
import { highlighter } from "./highlight";
import { PALETTES, type Palette } from "./palettes";
import { cssHex, themeAttrs } from "./theme";
import { C } from "../../shared/fixture";

const set = new URLSearchParams(location.search).get("set");
const SHOWN = set === "warm" ? PALETTES.filter((p) => p.id.startsWith("warm-")) : PALETTES;

const snippet = [
  "All 6 tasks in `add-approval-relay` are verified against their checks.",
  "",
  "```ts",
  "// expiry is checked before anything is stored",
  "export async function decide(req: Approval, d: Decision) {",
  '  if (req.expiresAt < Date.now()) return expire(req, "late");',
  "  await store.put(req.id, { ...d, ttl: 900 });",
  "  return lanes.get(req.lane).deliver(d);",
  "}",
  "```",
].join("\n");

function Tiers() {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Risk tiers">
      <span className="mr-1 text-xs text-muted">Risk tiers</span>
      <Chip size="sm" variant="soft">
        <Shield className="size-3" aria-hidden="true" />
        <Chip.Label>outside scope</Chip.Label>
      </Chip>
      <Chip size="sm" color="warning" variant="soft">
        <Globe className="size-3" aria-hidden="true" />
        <Chip.Label>external</Chip.Label>
      </Chip>
      <Chip size="sm" color="danger" variant="soft">
        <TrashBin className="size-3" aria-hidden="true" />
        <Chip.Label>irreversible</Chip.Label>
      </Chip>
      <Chip size="sm" color="danger" variant="soft">
        <Key className="size-3" aria-hidden="true" />
        <Chip.Label>credential</Chip.Label>
      </Chip>
    </div>
  );
}

function KeyArea({ hlReady }: { hlReady: boolean }) {
  return (
    <div className="flex flex-col gap-4 pt-5">
      <div className="flex flex-col items-end gap-1 px-5">
        <div className="bubble max-w-[80%] rounded-2xl bg-bubble px-4 py-2.5 text-sm text-bubble-foreground">{C.owner.text}</div>
        <time className="text-xs text-muted">{C.owner.time}</time>
      </div>
      <div className="flex gap-3 px-5">
        <Avatar size="sm">
          <Avatar.Fallback>{C.bot.mono}</Avatar.Fallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-baseline gap-2 text-sm">
            <span className="font-medium">Architect</span>
            <time className="text-xs text-muted">{C.bot.time}</time>
          </div>
          <Typography.Prose>
            <Markdown remarkPlugins={[remarkGfm]} components={md(hlReady)}>
              {snippet}
            </Markdown>
          </Typography.Prose>
          <ApprovalCard state="pending" setState={() => {}} />
          <Tiers />
        </div>
      </div>
      <Dock view="streaming" live empty={false} approvalPending onStop={() => {}} />
    </div>
  );
}

function Tile({ p, hlReady, onMeasured }: { p: Palette; hlReady: boolean; onMeasured: (id: string) => void }) {
  const light = useRef<HTMLDivElement>(null);
  const dark = useRef<HTMLDivElement>(null);
  const [hex, setHex] = useState<[string, string] | null>(null);
  useEffect(() => {
    setHex([cssHex(light.current!, "var(--accent)"), cssHex(dark.current!, "var(--accent)")]);
    onMeasured(p.id);
  }, []);
  return (
    <section className="overflow-hidden rounded-2xl border border-black/10 bg-white" aria-label={p.name} data-palette-tile={p.id}>
      <header className="flex items-baseline gap-3 px-5 py-3 text-[#18181b]">
        <h2 className="text-base font-semibold">{p.name}</h2>
        <code className="font-mono text-xs text-[#52525b]">{p.id}</code>
        <span className="truncate text-sm text-[#52525b]">{p.character}</span>
        {hex && (
          <span className="ml-auto flex flex-none items-center gap-3 font-mono text-xs text-[#3f3f46]">
            <span className="flex items-center gap-1.5">
              <i className="size-3 rounded-full border border-black/15" style={{ background: hex[0] }} />
              light {hex[0]}
            </span>
            <span className="flex items-center gap-1.5">
              <i className="size-3 rounded-full border border-black/15" style={{ background: hex[1] }} />
              dark {hex[1]}
            </span>
          </span>
        )}
      </header>
      <div className="grid grid-cols-2">
        <div ref={light} {...themeAttrs(p.id, "light")} className="light bg-background text-foreground">
          <KeyArea hlReady={hlReady} />
        </div>
        <div ref={dark} {...themeAttrs(p.id, "dark")} className="dark bg-background text-foreground">
          <KeyArea hlReady={hlReady} />
        </div>
      </div>
    </section>
  );
}

function Board() {
  const [hlReady, setHlReady] = useState(false);
  const measured = useRef(new Set<string>());
  const [allMeasured, setAllMeasured] = useState(false);
  useEffect(() => {
    highlighter.then(() => setHlReady(true));
  }, []);
  useEffect(() => {
    if (hlReady && allMeasured) document.documentElement.dataset.ready = "";
  }, [hlReady, allMeasured]);
  return (
    <main className="w-[2492px] bg-[#e4e4e7] p-8 font-sans">
      <header className="mb-6 flex items-baseline gap-4 text-[#18181b]">
        <h1 className="text-2xl font-semibold">talktalk · HeroUI palette board{set === "warm" ? " · warm family" : ""}</h1>
        <span className="text-sm text-[#52525b]">
          {SHOWN.length} themes · light | dark · HeroUI 3.2.8 structure, radii and type unchanged · one accent per view (the pending approval owns it)
        </span>
      </header>
      <div className="grid grid-cols-2 gap-6">
        {SHOWN.map((p) => (
          <Tile
            key={p.id}
            p={p}
            hlReady={hlReady}
            onMeasured={(id) => {
              measured.current.add(id);
              if (measured.current.size === SHOWN.length) setAllMeasured(true);
            }}
          />
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Board />
  </StrictMode>,
);
