/* Palette switching: `?palette=<id>` + `?theme=light|dark`; `?controls=1` shows a small dev panel.
 * A palette is applied HeroUI's way: `data-theme` (+ the `light` / `dark` class, so HeroUI's calculated
 * tokens and the `dark:` variant follow) on <html>, or on any subtree (the board does this per tile). */
import { useEffect, useLayoutEffect, useState } from "react";
import { Button, Card, Dropdown, Label } from "@heroui/react";
import { Icon, MenuCheck } from "./icons";
import { PALETTES, PALETTE_IDS, PRODUCT_PALETTE, themeName } from "./palettes";
import { initialTheme, type Theme } from "../../shared/fixture";

const params = new URLSearchParams(location.search);
const asked = params.get("palette") ?? "";
export const initialPalette = PALETTE_IDS.includes(asked) ? asked : PRODUCT_PALETTE;
export const showControls = params.get("controls") === "1";

export function themeAttrs(palette: string, scheme: Theme) {
  return { className: scheme, "data-theme": themeName(palette, scheme), "data-palette": palette } as const;
}

export function applyTheme(el: HTMLElement, palette: string, scheme: Theme) {
  el.classList.toggle("dark", scheme === "dark");
  el.classList.toggle("light", scheme === "light");
  el.dataset.theme = themeName(palette, scheme);
  el.dataset.palette = palette;
}

/** Resolve any CSS colour expression against `el` and return it as #rrggbb (canvas round-trip). */
export function cssHex(el: Element, expr: string): string {
  const probe = document.createElement("span");
  probe.style.color = expr;
  el.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return "#" + [r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function useTheme() {
  const [palette, setPalette] = useState(initialPalette);
  const [scheme, setScheme] = useState<Theme>(initialTheme);
  useLayoutEffect(() => {
    applyTheme(document.documentElement, palette, scheme);
    if (showControls) {
      const url = new URL(location.href);
      url.searchParams.set("palette", palette);
      url.searchParams.set("theme", scheme);
      history.replaceState(null, "", url);
    }
  }, [palette, scheme]);
  return { palette, scheme, setPalette, setScheme };
}

export function DevControls({ palette, scheme, setPalette, setScheme }: ReturnType<typeof useTheme>) {
  const i = PALETTE_IDS.indexOf(palette);
  const step = (d: number) => setPalette(PALETTE_IDS[(i + d + PALETTE_IDS.length) % PALETTE_IDS.length]);
  const flip = () => setScheme(scheme === "dark" ? "light" : "dark");
  const [hex, setHex] = useState("");
  useEffect(() => setHex(cssHex(document.body, "var(--accent)")), [palette, scheme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
      if (e.key === "[") step(-1);
      else if (e.key === "]") step(1);
      else if (e.key === "\\") flip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <Card role="region" aria-label="配色控制" className="fixed bottom-3 left-3 z-50 w-[224px] gap-2 p-2.5 shadow-overlay">
      <div className="flex items-center gap-1">
        <Button isIconOnly size="sm" variant="ghost" aria-label="上一套配色" onPress={() => step(-1)}>
          <Icon name="chevron-left" />
        </Button>
        <Dropdown>
          <Button size="sm" variant="tertiary" className="min-w-0 flex-1 justify-between">
            <span className="truncate">{PALETTES[i].name}</span>
            <Icon name="chevron-down" />
          </Button>
          <Dropdown.Popover>
            <Dropdown.Menu
              aria-label="配色"
              selectionMode="single"
              selectedKeys={[palette]}
              onSelectionChange={(keys) => {
                const k = keys === "all" ? null : [...keys][0];
                if (k) setPalette(String(k));
              }}
            >
              {PALETTES.map((p) => (
                <Dropdown.Item key={p.id} id={p.id} textValue={p.name}>
                  <Label>{p.name}</Label>
                  <MenuCheck />
                </Dropdown.Item>
              ))}
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
        <Button isIconOnly size="sm" variant="ghost" aria-label="下一套配色" onPress={() => step(1)}>
          <Icon name="chevron-right" />
        </Button>
      </div>
      <div className="flex items-center gap-2 px-1">
        <Button size="sm" variant="tertiary" onPress={flip} aria-label={`切换到${scheme === "dark" ? "浅色" : "深色"}`}>
          {/* sun ↔ moon is a declared morph (icons.json): the same glyph morphs when the scheme flips */}
          <Icon name={scheme === "dark" ? "sun" : "moon"} />
          {scheme === "dark" ? "浅色" : "深色"}
        </Button>
        <span className="ml-auto flex items-center gap-1.5 font-mono text-xs text-muted">
          <i className="size-3 rounded-full bg-accent" aria-hidden="true" />
          {hex}
        </span>
      </div>
      <p className="px-1 text-xs text-muted">
        <kbd>[</kbd> <kbd>]</kbd> 切换配色 · <kbd>\</kbd> 浅色/深色
      </p>
    </Card>
  );
}
