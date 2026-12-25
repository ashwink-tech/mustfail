import { defineConfig } from '@playwright/test';
// E2E_BROWSER=firefox|webkit runs the one browser test on that engine (CI); the default is installed Chrome.
const engine = process.env.E2E_BROWSER && process.env.E2E_BROWSER !== 'chrome' ? process.env.E2E_BROWSER as 'firefox' | 'webkit' : null;
export default defineConfig({
  testDir: './tests', workers: 2, fullyParallel: true, reporter: [['list']],
  use: { baseURL: 'http://localhost:4129', ...(engine ? { browserName: engine } : { channel: 'chrome' }) },
  webServer: { command: 'node server.js', port: 4129, reuseExistingServer: true },
});
