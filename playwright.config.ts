import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'browser-tests',
  timeout: 90_000,
  fullyParallel: false,
  reporter: 'list',
  use: { baseURL: 'http://localhost:5191' },
  webServer: {
    command: 'npx vite --config vite.demo.config.ts --port 5191 --strictPort',
    url: 'http://localhost:5191',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
