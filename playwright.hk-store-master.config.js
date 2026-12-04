import base from './playwright.config.js';
export default {...base,workers:1,testIgnore:[],testMatch:'hkStoreMasterV2.spec.js',timeout:60000,globalTimeout:240000,reporter:'list',outputDir:'test-results/hk-store-master-v2',use:{...base.use,video:'off'},webServer:{...base.webServer,reuseExistingServer:false,env:{...base.webServer.env,VITE_RETAIL_HK_MIS_STANDARD_ENABLED:'true'}}};
