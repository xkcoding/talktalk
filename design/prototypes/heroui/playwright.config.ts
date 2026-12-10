import { defineConfig, devices } from "@playwright/test";

/* HeroUI prototype palettes: production build served by `vite preview`, WebKit, 2x, 1280×900.
 * Run from design/: bunx playwright test -c prototypes/heroui/playwright.config.ts [contrast|palettes] */
export const PORT = 5192;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  reporter: "list",
  timeout: 120_000,
  use: { baseURL: `http://127.0.0.1:${PORT}` },
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"], deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } } }],
  webServer: {
    command: "bun run build && bun run preview",
    cwd: ".",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
