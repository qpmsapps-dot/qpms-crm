import {defineConfig} from '@playwright/test';
export default defineConfig({
 testDir:'./tests/browser',
 testMatch:['mepcOperationalParity.spec.js','mepcFaultCoordinator.spec.js'],
 timeout:120000,expect:{timeout:15000},workers:1,reporter:'list',
 use:{baseURL:'http://127.0.0.1:4174',browserName:'chromium',headless:true,trace:'retain-on-failure',launchOptions:process.env.MEPC_TEST_CHROMIUM?{executablePath:process.env.MEPC_TEST_CHROMIUM,args:['--no-sandbox','--disable-dev-shm-usage']}:{}},
 webServer:{command:'npm run dev -- --host 127.0.0.1 --port 4174',url:'http://127.0.0.1:4174',reuseExistingServer:false,timeout:90000,env:{VITE_ENABLE_DEMO_AUTH:'true',VITE_APP_MODE:'demo',VITE_SUPABASE_URL:'',VITE_SUPABASE_ANON_KEY:'',VITE_API_URL:'http://127.0.0.1:4999'}}
});
