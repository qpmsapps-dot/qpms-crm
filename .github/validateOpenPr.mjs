// Pre-merge acceptance overlay. Does not push, merge, migrate or deploy anything.
import fs from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {resolveTarget,inspectDelta} from './prIntegrity.mjs';
const number=process.argv[2],kind=process.argv[3];
if(!/^[1-9][0-9]*$/.test(number)||!['reporting','attendance-wo'].includes(kind))throw Error('Explicit candidate and acceptance suite required');
const git=args=>execFileSync('git',args,{encoding:'utf8'}).trim();
const ci=git(['rev-parse','HEAD']),base=resolveTarget();
git(['fetch','origin',`refs/pull/${number}/head`]);const candidate=git(['rev-parse','FETCH_HEAD']);
const overlay=ci===candidate?[]:git(['diff','--name-only',base,ci]).split('\n').filter(Boolean);
if(overlay.some(p=>!/^\.github\/|^tests\/|^docs\//.test(p)))throw Error('CI overlay contains application changes');
git(['checkout','--detach',candidate]);
if(overlay.length)git(['restore','--source='+ci,'--staged','--worktree','--',...overlay]);
console.log(JSON.stringify({kind:overlay.length?'pre-merge-ci-overlay':'native-candidate',pr:number,candidate,ci,base,overlayFiles:overlay,productionWrites:false}));
console.log(JSON.stringify(inspectDelta({base,working:true})));
function run(args){const r=spawnSync(process.execPath,args,{stdio:'inherit',env:process.env});if(r.status!==0)process.exit(r.status||1);}
const suites=['backend/tests/retailAttendanceCorrection.test.js','backend/tests/retailAttendanceXlsx.test.js','backend/tests/retailAttendanceExceptions.test.js',
 'backend/tests/retailAttendanceReportScope.test.js','backend/tests/retailAttendancePhase4.test.js','backend/tests/retailAttendanceTrend.test.js',
 'backend/tests/retailAttendanceNov2026.test.js','backend/tests/retailMisAccess.test.js','backend/tests/retailMisMountedAuth.test.js',
 'backend/tests/retailHkMisOperationsService.test.js','backend/tests/retailAttendanceCorrectionPostgres.test.js',
 'backend/tests/retailAttendanceExceptionsPostgres.test.js','tests/retailAttendanceCommit.test.js','tests/retailAttendanceExport.test.js'];
if(kind==='reporting'&&fs.existsSync('backend/tests/retailMisIssue139.test.js'))suites.push('backend/tests/retailMisIssue139.test.js');
if(kind==='attendance-wo')suites.push('tests/acceptance/pr141.mjs');
run(['--test',...suites]);
if(kind==='reporting')run(['node_modules/@playwright/test/cli.js','test','--config','tests/browser/issue139.config.js']);
