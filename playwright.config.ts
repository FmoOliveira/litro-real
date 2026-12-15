import { defineConfig, devices } from '@playwright/test';

const PORT = 8765;

// Runs the real production web bundle (Expo export) in a mobile Chromium with GPS and a simulated
// backend (see e2e/fixtures.ts). React Native components render through react-native-web, so this
// exercises App.tsx, api.ts, savings.ts and settings.ts (AsyncStorage → localStorage) end to end.
export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Pixel 7'],
    baseURL: `http://localhost:${PORT}`,
    locale: 'pt-PT',
    timezoneId: 'Europe/Lisbon',
    geolocation: { latitude: 38.7533, longitude: -9.1446 },
    permissions: ['geolocation'],
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'mobile-chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: `npx expo export --platform web && npx expo serve --port ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
