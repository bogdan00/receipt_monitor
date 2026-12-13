import { chromium, defineConfig } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppTestOptions } from './e2e/fixtures';

function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  if (process.env.CI) return undefined;
  const candidates = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

const CHROMIUM_LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage'];

/**
 * Wraps Chromium with e2e/single-cpu-chromium.sh on Linux when CDP CPU throttling
 * is enabled, preventing Chromium's SIGUSR2 ThreadCPUThrottler 42.95s cross-vCPU hang.
 */
function resolveSlowCpuLaunchOptions() {
  const baseExecutable = resolveChromiumExecutable();
  const realChromium = baseExecutable ?? chromium.executablePath();
  const wrapperPath = path.resolve('e2e/single-cpu-chromium.sh');

  if (
    process.platform === 'linux' &&
    realChromium &&
    fs.existsSync(realChromium) &&
    fs.existsSync('/usr/bin/taskset') &&
    fs.existsSync(wrapperPath)
  ) {
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) cleanEnv[k] = v;
    }
    cleanEnv.REAL_CHROMIUM_PATH = realChromium;
    return {
      executablePath: wrapperPath,
      args: CHROMIUM_LAUNCH_ARGS,
      env: cleanEnv,
    };
  }

  return {
    executablePath: baseExecutable,
    args: CHROMIUM_LAUNCH_ARGS,
  };
}

const PORT = Number(process.env.E2E_PORT || 4173);
const BASE_PATH = process.env.VITE_BASE_PATH || process.env.E2E_BASE_PATH || '/receipt_monitor/';
const BASE_URL = `http://127.0.0.1:${PORT}${BASE_PATH}`;
const isStrictGate = Boolean(process.env.CI || process.env.PRECHECK);

export default defineConfig<AppTestOptions>({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: isStrictGate,
  retries: 0,
  workers: process.env.E2E_WORKERS
    ? Number(process.env.E2E_WORKERS)
    : process.env.CI
      ? Math.max(3, Math.min(4, os.cpus().length))
      : Math.max(4, Math.min(8, os.cpus().length * 2)),
  timeout: 45_000,
  expect: {
    timeout: 8_000,
  },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    cpuThrottleRate: Number(process.env.E2E_CPU_THROTTLE || '1'),
    launchOptions: {
      executablePath: resolveChromiumExecutable(),
      args: CHROMIUM_LAUNCH_ARGS,
    },
  },
  projects: [
    {
      name: 'mobile',
      testMatch: /cuj-.*\.spec\.ts/,
      use: {
        cpuThrottleRate: 1,
      },
    },
    {
      name: 'mobile-compact',
      testMatch: /cuj-(01|03|04)-.*\.spec\.ts/,
      use: {
        viewport: { width: 360, height: 740 },
        cpuThrottleRate: 1,
      },
    },
    {
      name: 'mobile-slow-cpu',
      testMatch: /cuj-(02)-.*\.spec\.ts/,
      use: {
        cpuThrottleRate: 4,
        launchOptions: resolveSlowCpuLaunchOptions(),
      },
    },
  ],
  webServer: {
    command: `./node_modules/.bin/vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !isStrictGate,
    timeout: 30_000,
    env: {
      ...process.env,
      VITE_BASE_PATH: BASE_PATH,
    },
  },
});
