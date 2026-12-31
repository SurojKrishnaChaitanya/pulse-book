import { defineConfig, devices } from '@playwright/test';

const API_PORT = 4010;
const WEB_PORT = 5174;
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 12_000,
  },
  reporter: 'list',
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npx --workspace=backend tsx scripts/e2e-server.ts',
      url: `${API_URL}/ready`,
      reuseExistingServer: false,
      timeout: 30_000,
      cwd: '..',
    },
    {
      command: `npx vite --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        VITE_API_PROXY_TARGET: API_URL,
        VITE_API_BASE_URL: '/api/v1',
        VITE_SOCKET_URL: API_URL,
      },
    },
  ],
});
