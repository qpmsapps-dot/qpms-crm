// Explicit assignment roles only. Never promote legacy MIS/designation aliases.
export const RETAIL_MIS_ROLES = Object.freeze({CENTRAL_MIS:'Central MIS',MIS_HK:'HK-MIS',MIS_MEPC:'MEPC-MIS',MIS_OOS:'OOS-MIS'});
export const RETAIL_MIS_ASSIGNABLE_ROLES = Object.freeze(['MIS_HK','MIS_MEPC','MIS_OOS']);
export const RETAIL_OOS_STATES = Object.freeze(['TN','KA','KL','TG','AP-1','AP-2']);
export const retailOosState = value => retailMisState(value)==='PY'?'TN':retailMisState(value);
export const RETAIL_MIS_STATES = Object.freeze(['AP-1','AP-2','KA','KL','TG','TN','PY']);
export const retailMisAssignableStates=role=>role==='MIS_HK'?RETAIL_MIS_STATES:RETAIL_OOS_STATES;
export const RETAIL_MIS_MODULES = Object.freeze({
 CENTRAL_MIS:['dashboard','operations','stores','attendance-hk','attendance-mepc','cleaning','pest','training-hk','training-mepc','fault','maintenance','thermography','oos','imports'],
 MIS_HK:['dashboard','operations','attendance-hk','training-hk','cleaning','stores'],
 MIS_MEPC:['stores','attendance-mepc','fault','maintenance','thermography','training-mepc'],
 MIS_OOS:['oos'],
});
export const PADMA_RETAIL_IDENTITY = Object.freeze({profile_id:'83231458-af73-435a-abda-48bec9f29e5e',auth_user_id:'e843bc42-5f61-474d-8eca-1cf8d01ce2c1',employee_code:'QPMSAP2519'});
export const RETAIL_MIS_ASSIGNMENT_ADMIN = Object.freeze({profile_id:'d40c2b3f-87f1-4c34-8798-cf9b0d9ca784',auth_user_id:'79cd196c-c6f3-404a-b22a-d4683afefa3f',employee_code:'QPMSADMIN'});
// Exact existing operational Admin identities; never grant by role alone.
export const RETAIL_MIS_ONBOARDING_ADMINS = Object.freeze([
 RETAIL_MIS_ASSIGNMENT_ADMIN,
 Object.freeze({profile_id:'2a1d8895-ce8d-4bf0-9d70-dbc6af60414b',auth_user_id:'7e84cddf-821a-4513-b7ce-25895d660393',employee_code:'QPMSAP25191'}),
 Object.freeze({profile_id:'e2457d7a-018b-477e-9ba6-bd1021ed16aa',auth_user_id:'377ca7a2-95cc-4891-8840-338f2cb20bb9',employee_code:'QPMSTNC17010'}),
 Object.freeze({profile_id:'a2edb589-ff09-4df8-8cd3-543dae919f79',auth_user_id:'f9238141-8f44-4073-86aa-2749b8a3dccf',employee_code:'QPMSTN4887'}),
]);
export function isRetailMisOnboardingAdmin(profile,authUser){
 if(!profile||!authUser?.id||profile.auth_user_id!==authUser.id) return false;
 if(!['Admin','QPMS Admin'].includes(profile.role)||profile.is_active!==true||String(profile.status||'Active').toUpperCase()!=='ACTIVE'||profile.web_access_enabled!==true) return false;
 return RETAIL_MIS_ONBOARDING_ADMINS.some(a=>a.profile_id===profile.id&&a.auth_user_id===profile.auth_user_id&&a.employee_code===profile.employee_code);
}
export function retailMisRole(value){return Object.hasOwn(RETAIL_MIS_ROLES,value)?value:null;}
const retailFieldTrainingPath=/^\/api\/mobile-access\/training\/(?:categories|types|topics|zones|stores|sessions(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/(?:submit|cancel|topics(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?|evidence\/(?:upload-url|complete|batch-view|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/(?:content|view-url))?)))?)?)$/i;
export function retailMisFieldTrainingPath(path){return retailFieldTrainingPath.test(path);}
const retailFieldCleaningPath=/^\/api\/mobile-access\/deep-cleaning\/(?:stores|submissions(?:\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/(?:upload-url|submit|uploads\/(?:complete|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\/view-url)?)))?)?)$/i;
export function retailMisFieldCleaningPath(path){return retailFieldCleaningPath.test(path);}
export function retailMisApiAllowed(profile,path){
 if(!retailMisRole(profile?.role))return true;
 // These are individually authorized by the mobile field entitlement or the
 // existing shared profile/session endpoints. Web OFF must not block them.
 if(retailMisFieldTrainingPath(path)||(['MIS_HK','CENTRAL_MIS'].includes(profile?.role)&&retailMisFieldCleaningPath(path))||['/api/mobile-access/me','/api/mobile-access/retail-stores','/api/mobile-access/travel/own','/api/mobile-access/travel/end-day-status','/api/mobile-access/retail-checkin'].includes(path)||/^\/api\/profile\/(?:me|password-setup-complete|avatar)$/.test(path))return true;
 // The real database profile is looked up for every request. Explicit false
 // denies web-only API access even with a still-valid mobile/browser JWT.
 // Preserve older fixture/caller contracts that omit the optional flag.
 return profile.web_access_enabled!==false&&((profile.role==='CENTRAL_MIS'&&path==='/api/fault-tracker/import')||/^\/api\/reliance-retail\/(?:mis(?:\/|$)|access$)/.test(path));
}
export function retailMisState(value){const s=String(value||'').trim().toUpperCase();return s==='KN'?'KA':s==='TS'?'TG':RETAIL_MIS_STATES.includes(s)?s:null;}
export function retailMisScopeStates(states,{role='MIS_OOS'}={}){
 if(!Array.isArray(states)||!states.length)throw Object.assign(Error('Assign one or more explicit Retail states; AP and All States are not state grants.'),{statusCode:400});
 const result=states.map(role==='MIS_HK'?retailMisState:retailOosState);if(result.some(s=>!s))throw Object.assign(Error('Unknown or ambiguous Retail state.'),{statusCode:400});
 // HK retains explicit PY. Existing other-role assignment selectors are unchanged.
 return [...new Set(result)].sort();
}
export function retailMisCan(access,module,state){return Boolean(access?.active===true&&RETAIL_MIS_MODULES[access.role]?.includes(module)&&(!state||retailMisState(state)&&(access.role==='CENTRAL_MIS'||access.states?.some(s=>(module==='oos'?retailOosState(s):retailMisState(s))===(module==='oos'?retailOosState(state):retailMisState(state))))));}
export function assertRetailMis(access,module,state){if(!retailMisCan(access,module,state))throw Object.assign(Error('Outside assigned Retail role, module or geographic state.'),{statusCode:403});return access;}
export function retailMisRouteModule(path){
 const match=String(path).match(/^\/reliance-retail\/mis\/([a-z-]+)\/?$/);return match?.[1]||null;
}
export function retailMisHome(role){return '/reliance-retail/mis/'+(RETAIL_MIS_MODULES[role]?.[0]||'dashboard');}
export function verifyPadmaIdentity(profile){return Object.entries(PADMA_RETAIL_IDENTITY).every(([k,v])=>(k==='profile_id'?profile?.id:profile?.[k])===v)&&profile?.is_active===true;}
export function assertScopedQuotation(groups,stores,access){
 assertRetailMis(access,'oos');if(!groups?.length)throw Object.assign(Error('Valid quotation groups required.'),{statusCode:400});
 const states=new Set();for(const g of groups){const ids=new Set(g.store_ids||[]);if(!ids.size)throw Object.assign(Error('Quotation has no canonical stores.'),{statusCode:400});
  for(const id of ids){const matches=stores.filter(s=>s.id===id&&s.status==='Active');if(matches.length!==1)throw Object.assign(Error('Canonical Store Code unavailable.'),{statusCode:403});const s=matches[0];if(stores.filter(x=>String(x.store_code).trim().toUpperCase()===String(s.store_code).trim().toUpperCase()).length!==1)throw Object.assign(Error('Ambiguous Store Code.'),{statusCode:409});assertRetailMis(access,'oos',s.state);states.add(retailOosState(s.state));}
  if(!g.items?.length||g.items.some(i=>!ids.has(i.store_id)))throw Object.assign(Error('Quotation item/store mismatch.'),{statusCode:400});
 }
 if(states.size!==1)throw Object.assign(Error('Cross-state quotation files must be resolved as separately approved quotations; no partial import.'),{statusCode:403});
 return [...states][0];
}

// Scope based on verified assignment and the actual Retail roster, not UI role claims.
export const CENTRAL_TRACKED_ROLES=Object.freeze(['FO','Operations Manager','Branch Head']);
export function retailOperationsRoles(access){return access?.role==='CENTRAL_MIS'?CENTRAL_TRACKED_ROLES:['FO'];}
export function retailOperationsProfileStates(profile){
 const value=String(profile?.state||'').trim().toUpperCase();
 if(value==='AP')return ['AP-1','AP-2'];
 if(value==='AP & TG')return ['AP-1','AP-2','TG'];
 const single=retailMisState(value);return single?[single]:[];
}
export function centralOperationsProfileAllowed(access,profile,states){
 return isCentralOperationsAccess(access)&&profile?.business==='Reliance Retail'&&profile.is_active===true&&String(profile.status).toUpperCase()==='ACTIVE'&&CENTRAL_TRACKED_ROLES.includes(profile.role)&&retailOperationsProfileStates(profile).some(s=>states.includes(s));
}

export function isCentralOperationsAccess(access){return access?.role==='CENTRAL_MIS'&&access.active===true&&Array.isArray(access.states)&&RETAIL_MIS_STATES.every(s=>access.states.includes(s))&&access.states.every(s=>RETAIL_MIS_STATES.includes(s));}
