import {resolveTarget} from '../.github/prIntegrity.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {verifyCheckout,verifyPayload,mainBase,manifestPath,guardPath,workflowPath,reviewedWorkflow,show} from '../.github/sharedIntegrity.mjs';
const pins=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
const attendanceFiles=JSON.parse(fs.readFileSync('.github/shared-attendance-cutoff-pins.json','utf8')).files;
const files={...attendanceFiles,...pins.files},hash=path=>files[path]||'1'.repeat(40),baseWorkflow=show(mainBase,workflowPath);
const fixture={base:mainBase,pins,attendanceFiles,paths:[...Object.keys(files),manifestPath,workflowPath],hash,baseWorkflow,manifestHash:'1'.repeat(40),workflow:reviewedWorkflow(baseWorkflow,'1'.repeat(40),hash(guardPath))};
test('Issue 139 checks the dynamic target and retains historical payload evidence',()=>{
 assert.equal(verifyCheckout(resolveTarget(),true).ok,true);
 assert.equal(verifyPayload(fixture).ok,true);
});
for(const path of ['backend/services/retailHkMisOperationsService.js','backend/services/retailMisService.js','backend/routes/retailMisRoutes.js','src/pages/reliance-retail/RetailHkMisWorkspace.jsx','src/pages/reliance-retail/RetailMisWorkspace.jsx','src/utils/retailMisPeriod.js','.github/workflows/mis-reporting-issue139.yml'])test('unreviewed changes remain rejected: '+path,()=>{
 assert.equal(verifyPayload({...fixture,hash:p=>p===path?'0'.repeat(40):hash(p)}).ok,false);
 assert.equal(verifyPayload({...fixture,paths:fixture.paths.filter(p=>p!==path)}).ok,false);
});
for(const path of ['supabase/migrations/unauthorized_region_grant.sql','backend/routes/unreviewedFinancialEndpoint.js','Mobile_FO_V2/unreviewed.dart'])test('Issue 139 does not authorize extra scope '+path,()=>{
 assert.equal(verifyPayload({...fixture,paths:[...fixture.paths,path]}).ok,false);
});
test('unknown bases remain rejected',()=>assert.equal(verifyPayload({...fixture,base:'0'.repeat(40)}).ok,false));
