import {isRetailSouthHead} from '../shared/retailSouthHeadAccess.js';
import {isCooRetailViewer} from '../shared/retailCooViewer.js';
import {fieldTrainingScope, assertFieldTrainingCategory, assertFieldTrainingVisit, filterFieldTrainingSessions} from './retailMisFieldTrainingScope.js';
import { isRelianceRetailStore, isRelianceRetailValue, retailStateKey } from './clientDeepCleaningService.js';
import { foOperationalAllowedEmployeeCodes } from './foOperationalAccessService.js';
import { retailFoStateAllows } from './retailFoStoreScope.js';
import { resolveRetailHkTrainingScope, resolveRetailLeadershipTrainingScope, applyRetailTrainingStoreScope, isWideRetailTrainingScope, retailTrainingStorePredicate, applyRetailTrainingStateScope, retailTrainingFoCodes, retailTrainingFoProfiles, retailTrainingSouthHeadCodes, retailTrainingSouthHeadProfiles } from './retailTrainingReadScopeService.js';

export const RELIANCE_TRAINING_CLIENT_ID = '369d2d5f-396f-49f9-a47d-bfbc8f7cb922';
export const RELIANCE_TRAINING_CLIENT_CODE = 'reliance_retail';
export const TRAINING_CREATE_ROLES = new Set(['FO', 'KAM', 'OPERATIONSMANAGER', 'BRANCHHEAD']);

export class TrainingError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'TrainingError';
    this.statusCode = statusCode;
    this.code = code;
  }
}
export function trainingError(statusCode, code, message) {
  return new TrainingError(statusCode, code, message);
}

export function cleanTrainingText(value) {
  return String(value ?? '').trim();
}

export function normalizeTrainingKey(value) {
  return cleanTrainingText(value).toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

export function canonicalTrainingRole(value) {
  const role = normalizeTrainingKey(value);
  return ({FIELDOFFICER:'FO',KEYACCOUNTMANAGER:'KAM',OM:'OPERATIONSMANAGER',OPERATIONMANAGER:'OPERATIONSMANAGER',OPSMANAGER:'OPERATIONSMANAGER',BH:'BRANCHHEAD'})[role] || role;
}

export function trainingEmployeeCode(profile = {}) {
  return cleanTrainingText(profile.employee_code || profile.username).toUpperCase();
}

export function isActiveTrainingProfile(profile) {
  if (!profile || profile.is_active === false) return false;
  const status = normalizeTrainingKey(profile.status || 'ACTIVE');
  return !status || status === 'ACTIVE';
}

export function assertTrainingActor(profile, { mutation = false } = {}) {
  if (!profile) throw trainingError(401, 'unauthenticated', 'Authentication is required.');
  if (!isActiveTrainingProfile(profile)) {
    throw trainingError(403, 'inactive_profile', 'An active profile is required.');
  }
  const canonicalRole = canonicalTrainingRole(profile.role);
  if (mutation && !TRAINING_CREATE_ROLES.has(canonicalRole) && !fieldTrainingScope(profile)) {
    throw trainingError(403, 'forbidden_role', 'This role cannot change structured Training.');
  }
  if (mutation && !isRelianceRetailValue(profile.business) && !profile.trainingRetailVerified) {
    throw trainingError(403, 'forbidden_business', 'Reliance Retail authorization is required.');
  }
  if (!profile.id || !trainingEmployeeCode(profile)) {
    throw trainingError(403, 'profile_incomplete', 'Authenticated profile identity is incomplete.');
  }
  return profile;
}

function dbErrorMessage(error) {
  return cleanTrainingText(error?.message || error?.details || error?.code);
}

export function translateTrainingDatabaseError(error) {
  if (error instanceof TrainingError) return error;
  const message = dbErrorMessage(error);
  const code = cleanTrainingText(error?.code);
  const known = {
    training_category_forbidden: [403, 'category_forbidden', 'Your role cannot initiate or submit this Training category.'],
    training_creation_key_conflict: [409, 'creation_key_conflict', 'This creation identity belongs to a different draft.'],
    training_attendance_not_active: [409, 'attendance_not_active', 'Start Day and an active Check-In are required.'],
    training_site_visit_not_active: [409, 'site_visit_not_active', 'This visit has ended. Training is read-only.'],
    training_visit_not_active: [409, 'site_visit_not_active', 'This visit has ended. Training is read-only.'],
    training_store_scope_forbidden: [403, 'store_scope_forbidden', 'Select an active Training store in your authorized state and zone.'],
    training_session_not_found: [404, 'session_not_found', 'Training session was not found.'],
    training_attendance_not_found: [404, 'attendance_not_found', 'Attendance was not found.'],
    training_site_visit_not_found: [404, 'site_visit_not_found', 'Site visit was not found.'],
    training_store_not_found: [404, 'store_not_found', 'Store was not found.'],
    training_category_not_found: [404, 'category_not_found', 'Training category was not found.'],
    training_type_not_found: [404, 'training_type_not_found', 'Training type was not found.'],
    training_attendee_not_found: [404, 'attendee_not_found', 'Training attendee was not found.'],
    training_session_topic_not_found: [404, 'session_topic_not_found', 'Selected training topic was not found.'],
    training_evidence_not_found: [404, 'evidence_not_found', 'Training evidence was not found.'],
    training_session_immutable: [409, 'session_immutable', 'Submitted or cancelled Training sessions cannot be changed.'],
    training_not_session_creator: [403, 'not_session_creator', 'Only the session creator may change this draft.'],
    training_create_role_forbidden: [403, 'forbidden_role', 'This role cannot create structured Training.'],
    training_mutation_forbidden: [403, 'forbidden_role', 'This profile cannot change structured Training.'],
    training_actor_business_forbidden: [403, 'forbidden_business', 'Reliance Retail authorization is required.'],
    training_attendance_forbidden: [403, 'attendance_forbidden', 'Attendance is outside your authorized scope.'],
    training_site_visit_forbidden: [403, 'site_visit_forbidden', 'Site visit is outside your authorized scope.'],
    training_cross_state_forbidden: [403, 'cross_state_forbidden', 'Cross-state Training access is not allowed.'],
    training_non_reliance_store: [403, 'non_reliance_store', 'Structured Training is available only for Reliance Retail sites.'],
    training_duplicate_topic_ids: [409, 'duplicate_topics', 'Duplicate topic IDs are not allowed.'],
    training_topic_category_mismatch: [400, 'topic_category_mismatch', 'All selected topics must belong to the session category.'],
    training_topic_has_evidence: [409, 'topic_has_evidence', 'A topic with evidence cannot be removed.'],
    training_category_change_has_topics: [409, 'category_change_has_topics', 'Remove selected topics before changing category.'],
    training_evidence_upload_incomplete: [409, 'evidence_upload_incomplete', 'All evidence uploads must complete before submission.'],
    training_attendee_required: [400, 'attendee_required', 'At least one attendee is required.'],
    training_topic_required: [400, 'topic_required', 'At least one topic is required.'],
    training_topic_evidence_required: [400, 'topic_evidence_required', 'Each selected topic requires evidence.'],
    training_topic_evidence_at_least_one: [400, 'topic_evidence_required', 'At least one selected topic requires evidence.'],
    training_group_photo_required: [400, 'group_photo_required', 'A group photo is required.'],
    training_attendance_sheet_required: [400, 'attendance_sheet_required', 'An attendance sheet is required.'],
    training_document_required: [400, 'training_document_required', 'A training document is required.'],
  };
  for (const [needle, mapped] of Object.entries(known)) {
    if (message.includes(needle)) return trainingError(...mapped);
  }
  if (code === 'PGRST202' || code === '42883') return trainingError(503, 'training_contract_unavailable', 'The Training database contract is unavailable. Contact your administrator before retrying.');
  if (code === '23505') return trainingError(409, 'duplicate_record', 'This Training record already exists.');
  if (code === '42501') return trainingError(403, 'forbidden', 'Training access is not allowed.');
  if (code === 'P0002') return trainingError(404, 'not_found', 'Training resource was not found.');
  if (code === '22023') return trainingError(400, 'validation_error', 'Training request validation failed.');
  return error;
}

export function safeTrainingError(response, rawError) {
  const error = translateTrainingDatabaseError(rawError);
  const status = Number(error?.statusCode || 500);
  response.status(status).json({
    ok: false,
    code: error?.code || (status >= 500 ? 'training_internal_error' : 'training_request_failed'),
    message: status >= 500 ? 'Training request failed.' : error.message,
  });
}

async function one(query, fallbackCode, fallbackMessage) {
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) throw trainingError(404, fallbackCode, fallbackMessage);
  return data;
}

function employeeMatches(profile, record) {
  const actor = trainingEmployeeCode(profile);
  return [record?.employee_code, record?.fo_user_id, record?.username]
    .map((value) => cleanTrainingText(value).toUpperCase())
    .filter(Boolean)
    .includes(actor);
}

function stateMatches(profile, state) {
  const field=fieldTrainingScope(profile);
  if(field)return field.states.includes(state);
  if (canonicalTrainingRole(profile?.role) === 'FO') return retailFoStateAllows(profile.state, state);
  const actorState = retailStateKey(profile?.state);
  return !actorState || actorState === retailStateKey(state);
}

export async function loadTrainingCreateContext(client, profile, input = {}) {
  profile = await resolveTrainingMutationProfile(client, profile);
  assertTrainingActor(profile, { mutation: true });
  const attendanceId = cleanTrainingText(input.attendance_id);
  const siteVisitId = cleanTrainingText(input.site_visit_id);
  if (!attendanceId || !siteVisitId) {
    throw trainingError(400, 'attendance_context_required', 'Attendance and site visit are required.');
  }
  const attendance = await one(
    client.from('fo_attendance').select('*').eq('id', attendanceId),
    'attendance_not_found',
    'Attendance was not found.',
  );
  if (!employeeMatches(profile, attendance)) {
    throw trainingError(403, 'attendance_forbidden', 'Attendance is outside your authorized scope.');
  }
  if (attendance.logout_time || normalizeTrainingKey(attendance.status) !== 'ACTIVE') {
    throw trainingError(409, 'attendance_not_active', 'A current active attendance is required.');
  }
  const visit = await one(
    client.from('fo_site_visits').select('*').eq('id', siteVisitId),
    'site_visit_not_found',
    'Site visit was not found.',
  );
  if (visit.attendance_id !== attendance.id) {
    throw trainingError(400, 'visit_attendance_mismatch', 'Site visit does not belong to the selected attendance.');
  }
  if (!employeeMatches(profile, visit)) {
    throw trainingError(403, 'site_visit_forbidden', 'Site visit is outside your authorized scope.');
  }
  if (!visit.check_in_time || visit.check_out_time || visit.checkout_time) {
    throw trainingError(409, 'site_visit_not_active', 'A current checked-in site visit is required.');
  }
  const field=fieldTrainingScope(profile);
  if(field)assertFieldTrainingVisit(field,attendance,visit,{active:true});
  return { attendance, visit };
}

async function loadScopeRows(client) {
  const [{ data: profiles, error: profileError }, { data: hierarchy, error: hierarchyError }] = await Promise.all([
    client.from('profiles').select('*').eq('is_active', true).limit(5000),
    client.from('employee_hierarchy').select('*').eq('is_active', true).limit(5000),
  ]);
  if (profileError) throw profileError;
  if (hierarchyError) throw hierarchyError;
  return { profiles: profiles || [], hierarchy: hierarchy || [] };
}

export async function resolveTrainingReadScope(client, profile) {
  assertTrainingActor(profile);
  const field=fieldTrainingScope(profile);
  if(field)return {profiles:[],hierarchy:[],employeeCodes:new Set([field.employee]),fieldTraining:field};
  const retailScope = await resolveRetailLeadershipTrainingScope(client,profile)
    || await resolveRetailHkTrainingScope(client, profile);
  if (retailScope) {
    const southHead = isRetailSouthHead(profile);
    const profiles = await (southHead ? retailTrainingSouthHeadProfiles(client) : retailTrainingFoProfiles(client));
    return { profiles, hierarchy: [], retailScope, employeeCodes: new Set((southHead ? retailTrainingSouthHeadCodes : retailTrainingFoCodes)(profiles)) };
  }
  const { profiles, hierarchy } = await loadScopeRows(client);
  const codes = foOperationalAllowedEmployeeCodes(profile, profiles, hierarchy);
  const selfCode = trainingEmployeeCode(profile);
  if (selfCode) codes.add(selfCode);
  return { profiles, hierarchy, employeeCodes: codes };
}

function assertTrainingClient(session) {
  if (session.access_client_id !== RELIANCE_TRAINING_CLIENT_ID || session.access_client_code !== RELIANCE_TRAINING_CLIENT_CODE) {
    throw trainingError(403, 'cross_business_forbidden', 'Training session is outside Reliance Retail scope.');
  }
}
function trainingCreator(envelope) {
  return cleanTrainingText(envelope.employee_code || envelope.fo_user_id).toUpperCase();
}
function assertTrainingState(profile,session,retailScope,editable=false) {
  // Same global Admin reporting exception as the original single detail.
  const globalAdminReportRead=!editable&&(['ADMIN','QPMSADMIN'].includes(canonicalTrainingRole(profile.role))||isCooRetailViewer(profile))&&['submitted','completed'].includes(session.status);
  if(!retailScope&&!globalAdminReportRead&&!stateMatches(profile,session.state_snapshot))
    throw trainingError(403,'cross_state_forbidden','Training session is outside your state scope.');
}
function assertTrainingHierarchy(scope,creator){
  if(!scope.employeeCodes.has(creator))throw trainingError(403,'session_read_forbidden','Training session is outside your hierarchy scope.');
}
function assertTrainingStore(session,store){
  if(!store)throw trainingError(404,'store_not_found','Training store was not found.');
  if(!session.retail_store_id&&!isRelianceRetailStore(store))throw trainingError(403,'non_reliance_store','Training store is not Reliance Retail.');
}
export async function loadAuthorizedTrainingSession(client, profile, sessionId, { editable = false } = {}) {
  if (editable) profile = await resolveTrainingMutationProfile(client, profile);
  assertTrainingActor(profile, { mutation: editable });
  const field=fieldTrainingScope(profile);
  const retailScope = editable || field ? null : await resolveRetailLeadershipTrainingScope(client,profile)
    || await resolveRetailHkTrainingScope(client, profile);
  let sessionQuery = client.from('training_sessions').select('*').eq('id', sessionId);
  if(field)sessionQuery=sessionQuery.in('state_snapshot',field.states).eq('access_client_id',RELIANCE_TRAINING_CLIENT_ID).eq('access_client_code',RELIANCE_TRAINING_CLIENT_CODE);
  const wideScope=isWideRetailTrainingScope(retailScope);
  if (retailScope) sessionQuery = (wideScope?applyRetailTrainingStateScope(sessionQuery,retailScope):applyRetailTrainingStoreScope(sessionQuery,retailScope))
    .eq('access_client_id', RELIANCE_TRAINING_CLIENT_ID).eq('access_client_code', RELIANCE_TRAINING_CLIENT_CODE);
  const session = await one(
    sessionQuery,
    'session_not_found',
    'Training session was not found.',
  );
  if(wideScope&&(session.id!==sessionId||!retailTrainingStorePredicate(retailScope)(session)))throw trainingError(404,'session_not_found','Training session was not found.');
  const envelope = await one(
    client.from('fo_activity_submissions').select('*').eq('id', session.id).eq('activity_type', 'training'),
    'session_not_found',
    'Training envelope was not found.',
  );
  assertTrainingClient(session);
  const self = trainingEmployeeCode(profile);
  const creator = trainingCreator(envelope);
  if(field){
    const allowed=await filterFieldTrainingSessions(client,profile,[session],new Map([[envelope.id,envelope]]));
    if(allowed.length!==1)throw trainingError(403,'session_read_forbidden','Training session is outside your field scope.');
  }
  if (editable) {
    const category = await one(client.from('training_categories').select('*').eq('id', session.category_id), 'category_not_found', 'Training category was not found.');
    assertTrainingCategory(profile, category.code);
    if (session.status !== 'draft') throw trainingError(409, 'session_immutable', 'Submitted or cancelled Training sessions cannot be changed.');
    if (creator !== self) throw trainingError(403, 'not_session_creator', 'Only the session creator may change this draft.');
    const active=await loadTrainingCreateContext(client, profile, {
      attendance_id: session.attendance_id, site_visit_id: session.site_visit_id,
    });
    if(field&&active.visit.retail_store_id!==session.retail_store_id)throw trainingError(403,'store_scope_forbidden','Training must match the checked-in store.');
  } else if (retailScope || creator !== self) {
    const scope = await resolveTrainingReadScope(client, profile);
    assertTrainingHierarchy(scope,creator);
  }
  assertTrainingState(profile,session,retailScope,editable);
  const store = await one(
    client.from(session.retail_store_id ? 'reliance_retail_store_master' : 'store_master')
      .select('*')
      .eq('id', session.retail_store_id || session.store_id),
    'store_not_found',
    'Training store was not found.',
  );
  assertTrainingStore(session,store);
  return { session, envelope, store };
}

// Read-only submitted/completed batch for exports. All contexts are authorized
// before the caller reads any child table. Same hierarchy/state/client checks,
// no mutations, and no global permission cache.
export async function loadAuthorizedTrainingExportSessions(client,profile,ids){
 assertTrainingActor(profile);
 if(fieldTrainingScope(profile))throw trainingError(403,'field_export_forbidden','Use your own Training history.');
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 if(!Array.isArray(ids)||!ids.length||ids.length>25||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!uuid.test(id)))
  throw trainingError(400,'invalid_session_batch','Select 1 to 25 distinct Training sessions.');
 const retailScope=await resolveRetailLeadershipTrainingScope(client,profile)||await resolveRetailHkTrainingScope(client,profile);
 let query=client.from('training_sessions').select('*').in('id',ids);
 const wideScope=isWideRetailTrainingScope(retailScope);
 if(retailScope)query=(wideScope?applyRetailTrainingStateScope(query,retailScope):applyRetailTrainingStoreScope(query,retailScope)).eq('access_client_id',RELIANCE_TRAINING_CLIENT_ID).eq('access_client_code',RELIANCE_TRAINING_CLIENT_CODE);
 const rows=async q=>{const {data,error}=await q;if(error)throw error;return data||[];};
 const uniqueById=(items,requested)=>{const map=new Map();for(const item of items){if(!requested.includes(item.id)||map.has(item.id))throw trainingError(503,'training_scope_unverified','Training record identity unavailable.');map.set(item.id,item);}return map;};
 const candidateRows=await rows(query);
 const sessions=uniqueById(wideScope?candidateRows.filter(retailTrainingStorePredicate(retailScope)):candidateRows,ids);
 if(ids.some(id=>!sessions.has(id)))throw trainingError(404,'session_not_found','Training session was not found.');
 for(const session of sessions.values()){
  assertTrainingClient(session);
  if(!['submitted','completed'].includes(session.status))throw trainingError(409,'session_immutable','Only submitted or completed Training can be exported.');
  assertTrainingState(profile,session,retailScope);
 }
 const envelopes=uniqueById(await rows(client.from('fo_activity_submissions').select('*').in('id',ids).eq('activity_type','training')),ids);
 if(ids.some(id=>!envelopes.has(id)))throw trainingError(404,'session_not_found','Training envelope was not found.');
 const self=trainingEmployeeCode(profile),creators=ids.map(id=>trainingCreator(envelopes.get(id)));
 if(retailScope||creators.some(code=>code!==self)){
  const scope=await resolveTrainingReadScope(client,profile);
  creators.forEach(code=>{if(retailScope||code!==self)assertTrainingHierarchy(scope,code);});
 }
 const standardIds=[...new Set([...sessions.values()].filter(s=>!s.retail_store_id).map(s=>s.store_id).filter(Boolean))];
 const retailIds=[...new Set([...sessions.values()].map(s=>s.retail_store_id).filter(Boolean))];
 const [standard,retail]=await Promise.all([
  standardIds.length?rows(client.from('store_master').select('*').in('id',standardIds)):[],
  retailIds.length?rows(client.from('reliance_retail_store_master').select('*').in('id',retailIds)):[],
 ]);
 const standardById=uniqueById(standard,standardIds),retailById=uniqueById(retail,retailIds);
 return ids.map(id=>{
  const session=sessions.get(id),envelope=envelopes.get(id);
  const store=session.retail_store_id?retailById.get(session.retail_store_id):standardById.get(session.store_id);
  assertTrainingStore(session,store);
  return {session,envelope,store};
 });
}

// Only server-loaded assignments may supplement the authenticated profile business.
export async function resolveTrainingMutationProfile(client, profile) {
  assertTrainingActor(profile);
  if (isRelianceRetailValue(profile.business)) return profile;
  const {data, error} = await client.from('access_user_assignments').select('*,access_roles!inner(code,active)')
    .eq('profile_id', profile.id).eq('auth_user_id', profile.auth_user_id)
    .eq('client_id', RELIANCE_TRAINING_CLIENT_ID).eq('active', true).eq('verification_status', 'verified');
  if (error) throw error;
  const now = Date.now();
  const verified = (data || []).some(a => a.access_roles?.active === true
    && canonicalTrainingRole(a.access_roles.code) === canonicalTrainingRole(profile.role)
    && a.effective_from && Date.parse(a.effective_from) <= now
    && (!a.effective_to || Date.parse(a.effective_to) > now));
  return {...profile, trainingRetailVerified: verified};
}
export function assertTrainingCategory(profile, categoryCode) {
  assertTrainingActor(profile, {mutation: true});
  if(fieldTrainingScope(profile)){assertFieldTrainingCategory(profile,categoryCode);return;}
  const role = canonicalTrainingRole(profile.role);
  const allowed = categoryCode === 'hk' ? role === 'FO'
    : categoryCode === 'technical_mep' && ['KAM','OPERATIONSMANAGER','BRANCHHEAD'].includes(role);
  if (!allowed) throw trainingError(403, 'category_forbidden', 'Your role cannot initiate or submit this Training category.');
}
