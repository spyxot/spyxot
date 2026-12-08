import { defineConfig, devices } from "@playwright/test";

// Full-loop browser test against the real built CLI and server (`npm run build` first).
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  outputDir: "../.tmp/e2e-results",
});
