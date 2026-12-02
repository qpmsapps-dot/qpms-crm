import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import yaml from 'js-yaml';
import {classify,inspectDelta,resolveTarget} from '../.github/prIntegrity.mjs';
import {readReleaseEvidence} from '../.github/releaseEvidence.mjs';

test('multiple PRs and a moving target accept real changes without historical fingerprints',()=>{
 const original=process.cwd(),originalEvent=process.env.GITHUB_EVENT_PATH,dir=fs.mkdtempSync(path.join(os.tmpdir(),'qpms-ci-target-'));
 const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
 git('init');git('config','user.email','synthetic@example.invalid');git('config','user.name','Synthetic CI');
 fs.mkdirSync(path.join(dir,'backend'));fs.mkdirSync(path.join(dir,'tests'));
 fs.writeFileSync(path.join(dir,'backend/app.js'),'base');fs.writeFileSync(path.join(dir,'tests/app.test.js'),'retained');
 git('add','.');git('commit','-m','synthetic target');const base=git('rev-parse','HEAD');
 try{
  process.chdir(dir);delete process.env.GITHUB_EVENT_PATH;
  for(const branch of ['pr-one','pr-two']){
   git('checkout','-b',branch,base);fs.writeFileSync(path.join(dir,'backend/app.js'),branch);git('commit','-am',branch);
   const result=inspectDelta({base});assert.equal(result.ok,true);assert.deepEqual(result.paths,['backend/app.js']);
   assert.ok(result.modules.includes('attendance'));assert.ok(result.modules.includes('km'));assert.equal(result.releaseApproval,false);
  }
  git('checkout','-b','new-target',base);fs.writeFileSync(path.join(dir,'target.txt'),'new target');git('add','.');git('commit','-m','target advanced');
  const advanced=git('rev-parse','HEAD');git('checkout','pr-two');git('merge','new-target','--no-edit');
  assert.deepEqual(inspectDelta({base:advanced}).paths,['backend/app.js']);
  fs.unlinkSync(path.join(dir,'tests/app.test.js'));assert.throws(()=>inspectDelta({base:advanced,working:true}),/Tests\/workflows removed/);
  assert.throws(()=>resolveTarget('--all'),/Invalid target/);
  assert.throws(()=>resolveTarget('0'.repeat(40)),/Command failed/);
  const event=path.join(dir,'event.json');fs.writeFileSync(event,JSON.stringify({pull_request:{base:{sha:advanced}}}));
  assert.equal(resolveTarget(undefined,{GITHUB_EVENT_PATH:event}),advanced);
  assert.throws(()=>resolveTarget(base,{GITHUB_EVENT_PATH:event}),/differs from event/);
 }finally{process.chdir(original);if(originalEvent===undefined)delete process.env.GITHUB_EVENT_PATH;else process.env.GITHUB_EVENT_PATH=originalEvent;}
});

const workflows=()=>fs.readdirSync('.github/workflows').filter(p=>p.endsWith('.yml')).map(p=>[p,yaml.load(fs.readFileSync('.github/workflows/'+p,'utf8'))]);
test('shared paths trigger every existing module suite with read-only PR permissions',()=>{
 for(const [name,w] of workflows()){
  assert.equal(Object.hasOwn(w.on||{},'pull_request_target'),false,name);
  if(!w.on?.pull_request)continue;
  assert.deepEqual(w.permissions,{contents:'read'},name);
  for(const pattern of ['.github/**','backend/**','src/**','supabase/**','tests/**','package*.json'])assert.ok(w.on.pull_request.paths.includes(pattern),name+': '+pattern);
  for(const job of Object.values(w.jobs)){
   assert.equal(job['continue-on-error'],undefined,name);
   assert.equal(job.permissions,undefined,name);
   for(const step of job.steps||[])if(step.run)assert.doesNotMatch(step.run,/\$\{\{\s*inputs\./,name+': dispatch inputs must pass through quoted environment variables');
  }
 }
 assert.equal(classify(['src/components/shared.jsx']).modules.length,8);
 assert.equal(classify(['backend/shared/retailAttendance.js']).modules.length,8);
});

test('all existing functional, security, native SQL, lint, build and browser commands remain mandatory',()=>{
 for(const [name,current] of workflows()){
  let old;try{old=yaml.load(readReleaseEvidence('.github/workflows/'+name));}catch{continue;}
  for(const [id,job] of Object.entries(old.jobs)){
   for(const step of job.steps||[]){
    if(!step.run||!/(?:node --test|playwright test|eslint|npm run build|npm test)/.test(step.run))continue;
    const now=current.jobs[id]?.steps.find(s=>s.name===step.name&&s.run===step.run);
    assert.ok(now,name+': retained step '+step.name);
    assert.equal(now['continue-on-error'],step['continue-on-error']);assert.equal(now.if,step.if);
   }
  }
 }
});

test('immutable UI release mutation probes remain independently reproducible',()=>{
 const old=readReleaseEvidence('.github/workflows/retail-ui-visual-checks.yml');
 const block=old.match(/approved_phase6_ui = (\{[\s\S]*?\n          \})/)[1];
 const pins=JSON.parse(block.replace(/,\s*}/g,'}'));
 const valid=files=>Object.keys(files).length===Object.keys(pins).length&&Object.entries(pins).every(([p,h])=>files[p]===h);
 assert.equal(valid(pins),true);
 for(const p of Object.keys(pins)){
  const missing={...pins};delete missing[p];assert.equal(valid(missing),false);
  assert.equal(valid({...pins,[p]:'unreviewed'}),false);
 }
 for(const p of ['backend/server.js','supabase/migrations/unapproved.sql','src/context/AuthContext.jsx','src/pages/FOActivities.jsx','Mobile_FO_V2/lib/main.dart'])assert.equal(valid({...pins,[p]:'extra'}),false);
});
