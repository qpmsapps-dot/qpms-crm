// Routine PR classification, never authorization to merge, deploy or post data.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
export const git=args=>execFileSync('git',args,{encoding:'utf8'});
export function resolveTarget(explicit,env=process.env){
 const event=env.GITHUB_EVENT_PATH?JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH,'utf8')):{};
 const recorded=event.pull_request?.base?.sha;
 if(recorded&&explicit&&recorded!==explicit)throw Error('PR target differs from event base');
 const ref=recorded||explicit||env.BASE_SHA||`refs/remotes/origin/${env.GITHUB_BASE_REF||'main'}`;
 if(!/^[a-f0-9]{40}$|^refs\/remotes\/origin\/[A-Za-z0-9/_.-]+$/.test(ref))throw Error('Invalid target reference');
 return git(['rev-parse','--verify',`${ref}^{commit}`]).trim();
}
export function classify(paths){
 const shared=paths.some(p=>/^(?:\.github\/|backend\/|src\/|supabase\/|tests\/|package(?:-lock)?\.json$)/.test(p));
 return {modules:shared?['attendance','mis','dashboard','deep-cleaning','training','thermography','oos','km']:[],
  reviewRequired:paths.filter(p=>/^(?:\.github\/|supabase\/)|(?:auth|Access|permission|payroll|financial|Km|Attendance)/i.test(p))};
}
export function inspectDelta({base,head='HEAD',working=false}){
 const target=resolveTarget(base);
 const entries=git(['diff','--name-status','--no-renames',target,...(working?[]:[head])]).trim().split('\n').filter(Boolean).map(s=>s.split('\t'));
 if(working)entries.push(...git(['ls-files','--others','--exclude-standard']).trim().split('\n').filter(Boolean).map(p=>['A',p]));
 const deletedTests=entries.filter(([status,p])=>status==='D'&&/(?:\.test\.|\.spec\.|\/workflows\/)/.test(p)).map(([,p])=>p);
 const paths=entries.map(([,p])=>p);
 if(deletedTests.length)throw Error('Tests/workflows removed; explicit replacement review required: '+deletedTests.join(', '));
 return {ok:true,mode:'dynamic-target',base:target,head:git(['rev-parse',`${head}^{commit}`]).trim(),paths,...classify(paths),
  releaseApproval:false};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===fs.realpathSync(process.argv[1])){
 console.log(JSON.stringify(inspectDelta({base:process.argv[2]||undefined,working:process.argv.includes('--working-tree')})));
}
