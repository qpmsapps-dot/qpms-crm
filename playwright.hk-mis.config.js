import base from './playwright.config.js';

export default {
  ...base,
  testIgnore: [],
  testMatch: 'hkMisStandardScope.spec.js',
  reporter: 'list',
  outputDir: process.env.HK_MIS_BROWSER_OUTPUT_DIR || 'test-results/hk-mis',
  use: {
    ...base.use,
    ...(process.env.HK_MIS_CHROMIUM_PATH ? {
      video: 'off',
      launchOptions: {executablePath:process.env.HK_MIS_CHROMIUM_PATH,args:['--no-sandbox']},
    } : {}),
  },
  webServer: {
    ...base.webServer,
    reuseExistingServer: false,
    env:{
      ...base.webServer.env,
      VITE_RETAIL_HK_MIS_STANDARD_ENABLED:'true',
      // Loopback-only fixture: enables the Operations summary UI without real Auth.
      VITE_SUPABASE_URL:'http://127.0.0.1:4998',
      VITE_SUPABASE_ANON_KEY:'synthetic-local-fixture',
    },
  },
};
