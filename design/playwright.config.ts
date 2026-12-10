import { defineConfig, devices } from "@playwright/test";

const PORT = 4179;

export default defineConfig({
  testDir: "./scripts",
  testMatch: /(baseline|contrast)\.spec\.ts$/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    deviceScaleFactor: 2,
    viewport: { width: 880, height: 820 },
  },
  projects: [{ name: "webkit", use: { ...devices["Desktop Safari"], deviceScaleFactor: 2, viewport: { width: 880, height: 820 } } }],
  webServer: {
    command: `bun scripts/serve.ts --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/screens/approval-card/`,
    reuseExistingServer: true,
  },
});
