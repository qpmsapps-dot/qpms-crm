import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mainBase, manualKmBase, manualKmRegistry, manifestPath, guardPath, workflowPath, show, reviewedWorkflow, verifyPayload, verifyCheckout } from '../.github/sharedIntegrity.mjs';

function fixture() {
  const pins=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  const read=p=>JSON.parse(fs.readFileSync(p,'utf8')).files;
  const dashboardFiles=read('.github/shared-dashboard-pins.json'),attendanceFiles=read('.github/shared-attendance-cutoff-pins.json'),manualKmFiles=read(manualKmRegistry);
  const files={...dashboardFiles,...attendanceFiles,...manualKmFiles,...pins.files};
  const hash=p=>files[p]||'1'.repeat(40),manifestHash='1'.repeat(40),baseWorkflow=show(mainBase,workflowPath);
  return {base:mainBase,paths:[...Object.keys(files),manifestPath,workflowPath],pins,hash,manifestHash,baseWorkflow,
    dashboardFiles,attendanceFiles,manualKmFiles,workflow:reviewedWorkflow(baseWorkflow,manifestHash,hash(guardPath))};
}
test('exact PR #138 checkout passes default and integrated-base authorization',()=>{
  assert.equal(verifyCheckout().ok,true);
  assert.equal(verifyCheckout(manualKmBase).ok,true);
  assert.equal(verifyPayload(fixture()).ok,true);
});
test('every PR #138 path is mandatory and every reviewed byte is pinned',()=>{
  const f=fixture();
  assert.ok(f.pins.files[manualKmRegistry]);
  for(const p of [...Object.keys(f.manualKmFiles),manualKmRegistry,guardPath]){
    assert.equal(verifyPayload({...f,paths:f.paths.filter(x=>x!==p)}).ok,false,'missing '+p);
    assert.equal(verifyPayload({...f,hash:x=>x===p?'0'.repeat(40):f.hash(x)}).ok,false,'modified '+p);
  }
});
test('manual KM cannot authorize extra financial, auth, mobile, SQL or security changes',()=>{
  const f=fixture();
  for(const p of ['backend/services/foCanonicalKmEngineV2.js','src/utils/authRoles.js','Mobile_FO_V2/lib/main.dart',
    'supabase/migrations/unauthorized.sql','.github/workflows/unapproved.yml','.github/unapproved.mjs']){
    assert.equal(verifyPayload({...f,paths:[...f.paths,p]}).ok,false,p);
  }
  assert.equal(verifyPayload({...f,base:'0'.repeat(40)}).ok,false);
  for(const [from,to] of [['node --test','echo skipped'],['contents: read','contents: write']]){
    assert.equal(verifyPayload({...f,workflow:f.workflow.replace(from,to)}).ok,false);
  }
});
test('missing registry contents and inaccessible blobs fail closed',()=>{
  const f=fixture();
  assert.equal(verifyPayload({...f,manualKmFiles:{}}).ok,false);
  assert.equal(verifyPayload({...f,hash:()=>{throw Error('unavailable');}}).ok,false);
  assert.throws(()=>verifyCheckout('0'.repeat(40)),/bad object/);
});
