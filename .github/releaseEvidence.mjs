// This SHA identifies immutable evidence, NOT the baseline for current PRs.
import {execFileSync} from 'node:child_process';
export const evidenceCommit='a0444e0364f3820225f224796959d67b8ce5a668';
export function readReleaseEvidence(path){
 if(typeof path!=='string'||path.startsWith('/')||path.includes('..'))throw Error('Invalid evidence path');
 return execFileSync('git',['show',`${evidenceCommit}:${path}`],{encoding:'utf8'});
}
export function hasReleaseEvidence(path){
 if(typeof path!=='string'||path.startsWith('/')||path.includes('..'))throw Error('Invalid evidence path');
 try{execFileSync('git',['cat-file','-e',`${evidenceCommit}:${path}`],{stdio:'ignore'});return true;}catch{return false;}
}
