import { defineConfig, devices } from "@playwright/test";

/* Library prototypes (antd, heroui): production build served by `vite preview`, WebKit, 2x, 1280×900.
 * Run from design/: bunx playwright test -c prototypes/playwright.config.ts */
export const PORTS = { antd: 5191, heroui: 5192 } as const;

export default defineConfig({
  testDir: ".",
  testMatch: /baseline\.spec\.ts$/,
  fullyParallel: true,
  reporter: "list",
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"], deviceScaleFactor: 2, viewport: { width: 1280, height: 900 } } }],
  webServer: (Object.keys(PORTS) as (keyof typeof PORTS)[]).map((lib) => ({
    command: `bun run build && bun run preview`,
    cwd: `./${lib}`,
    url: `http://127.0.0.1:${PORTS[lib]}/`,
    reuseExistingServer: true,
    timeout: 120_000,
  })),
});
