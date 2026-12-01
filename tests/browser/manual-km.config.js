import {defineConfig} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import {resolve} from 'node:path';
export default defineConfig({testDir:'.',testMatch:'manualKm.spec.js',timeout:60000,expect:{timeout:15000},workers:1,reporter:'line',
  outputDir:resolve(os.tmpdir(),'qpms-manual-km-pr138-browser-results'),use:{baseURL:'http://127.0.0.1:4199',browserName:'chromium',headless:true,screenshot:'only-on-failure',trace:'retain-on-failure'},
  webServer:{command:'node tests/browser/serveManualKm.mjs',cwd:fileURLToPath(new URL('../..',import.meta.url)),url:'http://127.0.0.1:4199/tests/browser/fixtures/manual-km.html',reuseExistingServer:false,timeout:120000}});
