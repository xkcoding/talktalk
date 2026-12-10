import { curves, durations, iconMorph, reducedMotion, springs } from "../../../../design/system/motion.ts";

export { curves, durations, iconMorph, reducedMotion, springs };

export type ColorScheme = "light" | "dark";
export type MotionMode = "auto" | "reduced" | "full";

export const PRODUCT_THEME_LIGHT = "warm-coral";
export const PRODUCT_THEME_DARK = "warm-coral-dark";

export function themeNameFor(scheme: ColorScheme): string {
  return scheme === "dark" ? PRODUCT_THEME_DARK : PRODUCT_THEME_LIGHT;
}

export function applyTheme(el: HTMLElement, scheme: ColorScheme): void {
  el.classList.toggle("dark", scheme === "dark");
  el.classList.toggle("light", scheme === "light");
  el.dataset["theme"] = themeNameFor(scheme);
  el.dataset["radius"] = "balanced";
}

export function applyMotion(el: HTMLElement, mode: MotionMode): void {
  if (mode === "auto") {
    delete el.dataset["motion"];
    return;
  }
  el.dataset["motion"] = mode;
}

export function resolveInitialScheme(search: string, prefersDark: boolean): ColorScheme {
  const param = new URLSearchParams(search).get("theme");
  if (param === "light" || param === "dark") return param;
  return prefersDark ? "dark" : "light";
}

export function resolveInitialMotion(search: string): MotionMode {
  const param = new URLSearchParams(search).get("motion");
  if (param === "reduced" || param === "full") return param;
  return "auto";
}
