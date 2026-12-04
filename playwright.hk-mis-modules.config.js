import base from './playwright.config.js';

export default {
 ...base,
 testIgnore:[],
 testMatch:['hkMisWorkspace.spec.js','hkMisCleaningParity.spec.js'],
 reporter:'list',
 outputDir:'test-results/hk-mis-modules',
 use:{...base.use,video:'off',...(process.env.HK_MIS_CHROMIUM_PATH?{
  launchOptions:{executablePath:process.env.HK_MIS_CHROMIUM_PATH,args:['--no-sandbox']},
 }:{})},
 webServer:{...base.webServer,reuseExistingServer:false,env:{...base.webServer.env,VITE_RETAIL_HK_MIS_STANDARD_ENABLED:'false'}},
};
