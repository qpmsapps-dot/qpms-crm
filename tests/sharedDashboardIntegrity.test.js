// Fingerprint assertions below describe the immutable release, not current PR authorization.
import {readReleaseEvidence} from '../.github/releaseEvidence.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
const fs={readFileSync:readReleaseEvidence};
import { mainBase, manifestPath, guardPath, workflowPath, show, reviewedWorkflow, verifyPayload, verifyCheckout } from '../.github/sharedIntegrity.mjs';

const pins = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const registry = '.github/shared-dashboard-pins.json';
const dashboardFiles = JSON.parse(fs.readFileSync(registry, 'utf8')).files;
const files = { ...dashboardFiles, ...pins.files };
const hash = p => files[p] || '1'.repeat(40);
const baseWorkflow = show(mainBase, workflowPath), manifestHash = '1'.repeat(40);
const fixture = { base: mainBase, paths: [...Object.keys(files), manifestPath, workflowPath], pins, dashboardFiles, hash, baseWorkflow, manifestHash, workflow: reviewedWorkflow(baseWorkflow, manifestHash, hash(guardPath)) };

test('dashboard authorization requires the complete reviewed checkout', () => {
  assert.equal(verifyCheckout().ok, true);
  assert.equal(verifyPayload(fixture).ok, true);
  assert.ok(pins.files[registry], 'the extension registry is itself byte pinned');
});
for (const p of Object.keys(dashboardFiles)) {
  test('dashboard rejects missing file: ' + p, () => assert.equal(verifyPayload({ ...fixture, paths: fixture.paths.filter(x => x !== p) }).ok, false));
  test('dashboard rejects changed bytes: ' + p, () => assert.equal(verifyPayload({ ...fixture, hash: x => x === p ? '0'.repeat(40) : hash(x) }).ok, false));
}
for (const p of [registry, 'backend/server.js', 'src/utils/authRoles.js', 'src/components/Sidebar.jsx', 'Mobile_FO_V2/lib/main.dart', 'supabase/migrations/unapproved.sql']) {
  test('dashboard cannot authorize registry tampering or unrelated changes: ' + p, () => {
    const changed = Object.hasOwn(files, p) ? { hash: x => x === p ? '0'.repeat(40) : hash(x) } : { paths: [...fixture.paths, p] };
    assert.equal(verifyPayload({ ...fixture, ...changed }).ok, false);
  });
}
test('dashboard content does not replace the optional Training authorization', () => {
  const trainingFiles = JSON.parse(fs.readFileSync('.github/shared-training-pins.json', 'utf8')).files;
  const all = { ...trainingFiles, ...files };
  const combined = { ...fixture, trainingFiles, paths: [...Object.keys(all), manifestPath, workflowPath], hash: p => all[p] || hash(p) };
  assert.equal(verifyPayload(combined).ok, true);
  const p = 'backend/services/trainingService.js';
  assert.ok(trainingFiles[p]);
  assert.equal(verifyPayload({ ...combined, hash: x => x === p ? '0'.repeat(40) : combined.hash(x) }).ok, false);
});

test('shared reporting changes do not activate the absent optional Training release or get authorized', () => {
  const trainingFiles = JSON.parse(fs.readFileSync('.github/shared-training-pins.json', 'utf8')).files;
  const p = 'backend/services/trainingService.js';
  assert.ok(trainingFiles[p]);
  const result = verifyPayload({ ...fixture, trainingFiles, paths: [...fixture.paths, p], hash: x => {
    if (!Object.hasOwn(files, x)) throw Error('Unexpected lookup of absent optional file: ' + x);
    return hash(x);
  } });
  assert.equal(result.training, false);
  assert.equal(result.ok, false);
  assert.deepEqual(result.unexpected, [p]);
  assert.deepEqual(result.missing, []);
});
test('partial Training release and inaccessible protected blobs fail closed without throwing', () => {
  const trainingFiles = JSON.parse(fs.readFileSync('.github/shared-training-pins.json', 'utf8')).files;
  const marker = '.github/trainingV2Guard.mjs';
  const result = verifyPayload({ ...fixture, trainingFiles, paths: [...fixture.paths, marker], hash: p => {
    if (p === marker) throw Error('Missing blob');
    return hash(p);
  } });
  assert.equal(result.training, true);
  assert.equal(result.ok, false);
  assert.ok(result.missing.includes('.github/training-v2-pins.json'));
  assert.ok(result.mismatched.includes(marker));
});

test('attendance revision requires every reviewed blob and retains optional Training isolation',()=>{
 const registry='.github/shared-attendance-cutoff-pins.json';
 const attendanceFiles=JSON.parse(fs.readFileSync(registry,'utf8')).files;
 const trainingFiles=JSON.parse(fs.readFileSync('.github/shared-training-pins.json','utf8')).files;
 const combined={...files,...attendanceFiles,...pins.files};
 const candidate={...fixture,trainingFiles,attendanceFiles,paths:[...Object.keys(combined),manifestPath,workflowPath],hash:p=>combined[p]||hash(p)};
 assert.equal(verifyPayload(candidate).ok,true);assert.equal(verifyPayload(candidate).training,false);
 for(const p of [...Object.keys(attendanceFiles),registry]){
  assert.equal(verifyPayload({...candidate,paths:candidate.paths.filter(x=>x!==p)}).ok,false,p);
  assert.equal(verifyPayload({...candidate,hash:x=>x===p?'0'.repeat(40):candidate.hash(x)}).ok,false,p);
 }
 for(const p of ['backend/server.js','Mobile_FO_V2/lib/main.dart','.github/trainingV2Guard.mjs','supabase/migrations/unauthorized.sql'])assert.equal(verifyPayload({...candidate,paths:[...candidate.paths,p]}).ok,false,p);
 for(const [from,to] of [['node --test','echo skipped'],['contents: read','contents: write']])assert.equal(verifyPayload({...candidate,workflow:candidate.workflow.replace(from,to)}).ok,false);
});
