import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'.',testMatch:/retailMisIssue139\.spec\.js|hkMisWorkspace\.spec\.js/,
 timeout:45000,expect:{timeout:8000},workers:1,reporter:'list',
 outputDir:'../../test-results/issue139',
 use:{baseURL:'http://127.0.0.1:4193',browserName:'chromium',headless:true,trace:'retain-on-failure'},
 webServer:{command:'npm run dev -- --host 127.0.0.1 --port 4193 --strictPort',url:'http://127.0.0.1:4193',reuseExistingServer:false,timeout:60000,
  env:{VITE_ENABLE_DEMO_AUTH:'true',VITE_APP_MODE:'demo',VITE_SUPABASE_URL:'',VITE_SUPABASE_ANON_KEY:'',VITE_API_URL:'http://127.0.0.1:4999'}},
});
