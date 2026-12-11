import { defineConfig, devices } from "@playwright/test";

// Product Playwright WebKit project (1280x900, 2x, serves the production build).
// Run from repo root: bunx playwright test -c apps/shell/playwright.config.ts
const PORT = 4173;

export default defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.ts",
  snapshotPathTemplate: "{testDir}/baseline/{arg}{ext}",
  fullyParallel: true,
  reporter: "list",
  timeout: 120_000,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
  },
  projects: [
    {
      name: "webkit",
      use: {
        ...devices["Desktop Safari"],
        deviceScaleFactor: 2,
        viewport: { width: 1280, height: 900 },
      },
    },
  ],
  webServer: {
    command:
      "VITE_CATALOGUE=1 bun run build -- --outDir node_modules/.cache/shell-preview && bun run preview -- --outDir node_modules/.cache/shell-preview",
    cwd: import.meta.dirname,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env["CI"],
    timeout: 120_000,
  },
});
