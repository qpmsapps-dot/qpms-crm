import {resolveRetailMisFieldAccess} from './retailMisMobileAccessService.js';
export {retailMisFieldCleaningPath as fieldCleaningPath} from '../shared/retailMisAccess.js';
const scopes=new WeakMap();
const fail=(statusCode,code,message)=>Object.assign(new Error(message),{statusCode,code});
export const fieldCleaningScope=profile=>scopes.get(profile)||null;
export async function bindFieldCleaningProfile(client,auth,profile){
 let access;
 try{access=await resolveRetailMisFieldAccess(client,auth,profile)}catch(error){throw fail(error.status||403,error.code||'mobile_access_denied','Retail MIS field access is not enabled.');}
 const entry=access.assignments.find(a=>a.module==='retail_mis_field');
 if(!entry||!access.permissions.includes('deep_cleaning.create')||!['MIS_HK','CENTRAL_MIS'].includes(access.identity.role))throw fail(403,'cleaning_scope_denied','Only authorized HK or Central MIS field users can submit Deep Cleaning.');
 const bound={...profile};
 scopes.set(bound,Object.freeze({userId:access.identity.auth_user_id,employeeCode:access.identity.employee_code,states:Object.freeze([...entry.configuration.states])}));
 return bound;
}
export const fieldCleaningUuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export function assertFieldCleaningSubmission(scope,submission,contract){
 if(!submission||submission.submitted_by_user_id!==scope.userId||submission.submitted_by_employee_code!==scope.employeeCode||
 submission.business!=='Reliance Retail'||!scope.states.includes(submission.state)||!fieldCleaningUuid(submission.retail_store_id))throw fail(404,'submission_not_found','Deep Cleaning submission was not found.');
 if(submission.schedule_id||submission.metadata?.source==='retail-cleaning.v1'||submission.metadata?.contract_version!==contract)throw fail(409,'cleaning_upgrade_required','This record is not a compatible independent Deep Cleaning report. Keep the original record.');
}
export async function assertFieldCleaningCanonicalStores(client,scope,submissions,contract){
 if(!submissions.length)return;
 submissions.forEach(s=>assertFieldCleaningSubmission(scope,s,contract));
 const ids=[...new Set(submissions.map(s=>s.retail_store_id))];
 const {data,error}=await client.from('reliance_retail_store_master').select('id,state').in('id',ids).in('state',scope.states);
 if(error)throw error;
 const stores=new Map((data||[]).map(s=>[s.id,s]));
 if(submissions.some(s=>stores.get(s.retail_store_id)?.state!==s.state))throw fail(403,'cleaning_scope_denied','A store is outside your current authorized scope.');
}
