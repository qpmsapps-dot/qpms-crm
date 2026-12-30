import {fieldCleaningScope,fieldCleaningUuid,assertFieldCleaningCanonicalStores} from './retailMisFieldCleaningScope.js';
import { randomUUID } from 'node:crypto';
import {withCombinedReleaseOperation} from './combinedReleaseGate.js';
import { removeRetiredEvidenceObject } from './retiredEvidenceStorageService.js';
import { CLEANING_CONTRACT, actualCleaningDate, cleaningCommand, cleaningUuid, rejectScheduledWrite } from './deepCleaningIndependentContract.js';
import { scheduledCleaningCommand } from './retailCleaningDeliveryService.js';
import { normalizedStateKey, stateScopeQueryValues } from './workMappingScope.js';
import { retailFoStateAllows, retailFoStateKey, retailFoStateValues } from './retailFoStoreScope.js';

export const CLIENT_DEEP_CLEANING_BUCKET = 'client-deep-cleaning-uploads';
export const CLIENT_DEEP_CLEANING_BUSINESS = 'Reliance Retail';
export const CLIENT_DEEP_CLEANING_MAX_BYTES = 5 * 1024 * 1024;
export const CLIENT_DEEP_CLEANING_VIEW_URL_TTL_SECONDS = 10 * 60;

const DRAFT_STATUSES = new Set(['draft', 'uploading']);
const UPLOAD_TYPES = new Set(['before', 'after', 'checklist', 'document']);
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOCUMENT_MIME_TYPES = new Set(['application/pdf']);

export class ClientDeepCleaningError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'ClientDeepCleaningError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function clientDeepCleaningError(statusCode, code, message) {
  return new ClientDeepCleaningError(statusCode, code, message);
}

export function safeClientDeepCleaningError(response, error) {
  const status = Number(error?.statusCode || 500);
  response.status(status).json({
    ok: false,
    code: error?.code || (status >= 500 ? 'client_deep_cleaning_error' : 'invalid_request'),
    message: status >= 500 ? 'Deep Cleaning request failed.' : error.message,
  });
}

function text(value) {
  return String(value ?? '').trim();
}

function nullableText(value) {
  const clean = text(value);
  return clean || null;
}

function normalizeKey(value) {
  return text(value).toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

export function retailStateKey(value) {
  const key = normalizedStateKey(value);
  if (['PY','PUDUCHERRY','PONDICHERRY'].includes(key)) return 'TN';
  if (key==='KN')return 'KA';
  // AP-1 and AP-2 must never be merged for FO store selection.
  return key;
}

export function retailStateQueryValues(value) {
  const key = retailStateKey(value);
  if(key==='TN')return ['TN','PY','Tamil Nadu','Puducherry','Pondicherry'];
  if(key==='KA')return ['KA','KN','Karnataka'];
  if(key==='AP1')return ['AP-1','Andhra Pradesh - 1'];
  if(key==='AP2')return ['AP-2','Andhra Pradesh - 2'];
  if(key==='AP')return []; // Ambiguous AP without explicit AP-1 / AP-2 assignment.
  return stateScopeQueryValues(value);
}

function canonicalRole(value) {
  const key = normalizeKey(value);
  if (key === 'FO' || key === 'FIELDOFFICER') return 'FO';
  return text(value);
}

export function isRelianceRetailValue(value) {
  const key = normalizeKey(value);
  return key === 'RELIANCE' || key === 'RELIANCERETAIL';
}

export function isRelianceRetailStore(row) {
  if (!row) return false;
  return isRelianceRetailValue(row.business) || isRelianceRetailValue(row.client_name);
}

export function assertRelianceRetailFo(profile) {
  if (!profile) {
    throw clientDeepCleaningError(401, 'unauthenticated', 'Authentication is required.');
  }
  if (profile.is_active === false || normalizeKey(profile.status) === 'INACTIVE') {
    throw clientDeepCleaningError(403, 'inactive_profile', 'An active employee profile is required.');
  }
  const field=fieldCleaningScope(profile);
  if(field)return {userId:field.userId,employeeCode:field.employeeCode};
  if (canonicalRole(profile.role) !== 'FO') {
    throw clientDeepCleaningError(403, 'forbidden_role', 'Only FO users can use this Deep Cleaning workflow.');
  }
  if (!isRelianceRetailValue(profile.business)) {
    throw clientDeepCleaningError(403, 'forbidden_business', 'Reliance Retail authorization is required.');
  }
  const authUserId = nullableText(profile.auth_user_id);
  const employeeCode = nullableText(profile.employee_code || profile.username);
  if (!authUserId || !employeeCode) {
    throw clientDeepCleaningError(403, 'profile_incomplete', 'Authenticated profile is missing required identity fields.');
  }
  return {
    userId: authUserId,
    employeeCode,
  };
}

function sanitizePathPart(value, fallback = 'value') {
  const clean = text(value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return clean || fallback;
}

function extensionForMime(mimeType) {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  if (mimeType === 'application/pdf') return 'pdf';
  return 'jpg';
}

function uploadMimeSet(uploadType) {
  return uploadType === 'checklist' || uploadType === 'document'
    ? new Set([...IMAGE_MIME_TYPES, ...DOCUMENT_MIME_TYPES])
    : IMAGE_MIME_TYPES;
}

export function validateUploadInput(input = {}) {
  const uploadType = text(input.upload_type).toLowerCase();
  if (!UPLOAD_TYPES.has(uploadType)) {
    throw clientDeepCleaningError(400, 'invalid_upload_type', 'Upload type must be before, after, checklist, or document.');
  }
  const mimeType = text(input.mime_type).toLowerCase();
  if (!uploadMimeSet(uploadType).has(mimeType)) {
    throw clientDeepCleaningError(400, 'invalid_mime_type', 'Unsupported Deep Cleaning file type.');
  }
  const fileSize = Number(input.file_size);
  if (!Number.isInteger(fileSize) || fileSize < 1 || fileSize > CLIENT_DEEP_CLEANING_MAX_BYTES) {
    throw clientDeepCleaningError(400, 'invalid_file_size', 'Deep Cleaning uploads must be between 1 byte and 5 MB.');
  }
  return {
    uploadType,
    mimeType,
    fileSize,
    originalFilename: nullableText(input.filename || input.original_filename) || `upload.${extensionForMime(mimeType)}`,
  };
}

function validateDate(value, { required = false } = {}) {
  const clean = text(value);
  if (!clean) {
    if (required) throw clientDeepCleaningError(400, 'deep_cleaning_date_required', 'Deep Cleaning date is required.');
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw clientDeepCleaningError(400, 'invalid_deep_cleaning_date', 'Deep Cleaning date must be YYYY-MM-DD.');
  }
  return clean;
}

function validateDraftPayload(payload = {}, { requireStore = false } = {}) {
  const storeCode = nullableText(payload.store_code);
  if (requireStore && !storeCode) {
    throw clientDeepCleaningError(400, 'store_code_required', 'Store code is required.');
  }
  return {
    storeCode,
    deepCleaningDate: validateDate(payload.deep_cleaning_date),
    vendorName: nullableText(payload.vendor_name),
    remarks: nullableText(payload.remarks),
  };
}

export async function loadAuthorizedRetailZones(client, profile) {
  const state = retailStateKey(profile?.state);
  if (!state || state === 'ALL' || state === 'ALLSTATES') return [];
  const { data: assignments, error: assignmentError } = await client
    .from('reliance_retail_zone_fo_assignments')
    .select('zone_id')
    .eq('fo_profile_id', profile.id)
    .lte('effective_from', new Date().toISOString())
    .or(`effective_to.is.null,effective_to.gt.${new Date().toISOString()}`);
  if (assignmentError) throw assignmentError;
  const zoneIds = [...new Set((assignments || []).map((row) => row.zone_id).filter(Boolean))];
  if (!zoneIds.length) return [];
  const { data: zones, error: zoneError } = await client
    .from('reliance_retail_zones')
    .select('id,zone_code,zone_name,state,status')
    .in('id', zoneIds)
    .eq('status', 'Active');
  if (zoneError) throw zoneError;
  return (zones || []).filter((zone) => retailStateKey(zone.state) === state);
}

export async function loadRelianceRetailStore(client, profile, storeCode, storeId=null) {
  assertRelianceRetailFo(profile);
  const field=fieldCleaningScope(profile);
  if(field){
    if(!fieldCleaningUuid(storeId)||!nullableText(storeCode))throw clientDeepCleaningError(400,'canonical_store_required','Select the exact registered store again.');
    const {data:store,error}=await client.from('reliance_retail_store_master').select(storeSelect()).eq('id',storeId).eq('store_code',storeCode).eq('status','Active').in('state',field.states).maybeSingle();
    if(error)throw error;
    if(!store||store.id!==storeId||store.store_code!==storeCode||store.status!=='Active'||!field.states.includes(store.state))throw clientDeepCleaningError(403,'store_not_authorized','Store is outside your current assigned state.');
    return store;
  }
  const code=nullableText(storeCode),states=retailFoStateValues(profile.state);
  if(!code)throw clientDeepCleaningError(400,'store_code_required','Store Code is required.');
  if(!states.length)throw clientDeepCleaningError(403,'state_required','Verified geographic state is required.');
  const zones=await loadRetailStateZones(client,profile);
  const query=client.from('reliance_retail_store_master')
    .select(storeSelect()).eq('store_code',code).in('state',states).eq('status','Active').limit(2);
  const {data,error}=await query;
  if(error)throw error;
  const candidate=(data||[]).filter(row=>retailFoStateAllows(profile.state,row.state));
  if(candidate.length!==1)throw clientDeepCleaningError(400,'invalid_store','Store not found or is inactive, ambiguous, or outside your state/zone authorization.');
  const store=candidate[0],zone=zones.find(item=>item.id===store.zone_id);
  return {...store,zone_code:zone?.zone_code||store.zone_code||null,zone_name:zone?.zone_name||store.zone_name||null};
}

async function loadRetailStateZones(client, profile) {
  const {data,error}=await client.from('reliance_retail_zones')
    .select('id,zone_code,zone_name,state,status').eq('status','Active')
    .in('state',retailFoStateValues(profile.state));
  if(error)throw error;
  return data||[];
}

function pairMetadata(payload, submission, uploadType) {
  if (submission?.metadata?.evidence_format !== 'paired_v1') return {};
  if (uploadType !== 'before' && uploadType !== 'after') return {};
  const pairId = text(payload.pair_id);
  const pairOrder = Number(payload.pair_order);
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(pairId)
      || !Number.isInteger(pairOrder) || pairOrder < 1 || pairOrder > 100) {
    throw clientDeepCleaningError(400, 'invalid_comparison_pair', 'A valid comparison pair and display order are required.');
  }
  return { pair_id: pairId, pair_order: pairOrder };
}

export function assertCompleteComparisonPairs(submission, uploads) {
  if (submission?.metadata?.evidence_format !== 'paired_v1') return;
  const pairs = new Map();
  for (const upload of uploads.filter((row) => row.upload_type === 'before' || row.upload_type === 'after')) {
    const { pair_id: id, pair_order: order } = upload.metadata || {};
    if (!id || !Number.isInteger(order) || order < 1) {
      throw clientDeepCleaningError(400, 'incomplete_comparison_pair', 'Every image must belong to a comparison pair.');
    }
    const pair = pairs.get(id) || { order, before: 0, after: 0 };
    if (pair.order !== order) throw clientDeepCleaningError(400, 'invalid_comparison_pair', 'Comparison pair order is inconsistent.');
    pair[upload.upload_type] += 1;
    pairs.set(id, pair);
  }
  const orders = [...pairs.values()].map((pair) => pair.order);
  if (!pairs.size || new Set(orders).size !== orders.length
      || [...pairs.values()].some((pair) => pair.before !== 1 || pair.after !== 1)) {
    throw clientDeepCleaningError(400, 'incomplete_comparison_pair', 'Complete every Before / After comparison pair before submitting.');
  }
}


function storeSnapshot(store) {
  const metadata = store?.metadata && typeof store.metadata === 'object' && !Array.isArray(store.metadata)
    ? store.metadata
    : {};
  return {
    store_id: null,
    retail_store_id: store?.id || null,
    store_code: text(store?.store_code),
    store_name: nullableText(store?.store_name),
    client_name: CLIENT_DEEP_CLEANING_BUSINESS,
    state: nullableText(store?.state),
    city: nullableText(store?.city || metadata.city || metadata.location || metadata.store_city),
    store_format: nullableText(store?.store_format || metadata.store_format || metadata.format),
  };
}

function submissionSelect() {
  return 'id,request_id,schedule_id,final_outcome,not_done_reason,business,store_id,retail_store_id,store_code,store_name,client_name,state,city,store_format,deep_cleaning_date,performed_by_type,vendor_name,submitted_by_user_id,submitted_by_employee_code,remarks,status,submitted_at,metadata,created_at,updated_at';
}

function uploadSelect() {
  return 'id,submission_id,upload_type,storage_bucket,storage_path,original_filename,mime_type,file_size,sequence_no,uploaded_by_user_id,upload_status,metadata,created_at,uploaded_at';
}

function storeSelect() {
  return 'id,store_code,store_name,state,city,store_format,metadata,status,zone_id';
}

function serializeRelianceRetailStore(store) {
  const snapshot = storeSnapshot(store);
  return {
    id: snapshot.retail_store_id,
    store_code: snapshot.store_code,
    store_name: snapshot.store_name,
    client_name: snapshot.client_name,
    state: snapshot.state,
    business: CLIENT_DEEP_CLEANING_BUSINESS,
    city: snapshot.city,
    store_format: snapshot.store_format,
    zone_id: store.zone_id,
    zone_code: store.zone_code,
    zone_name: store.zone_name,
  };
}

function safeSearchTerm(value) {
  return text(value).replace(/[,%()]/g, ' ').trim();
}

export async function searchRelianceRetailStores(client, profile, filters = {}) {
  assertRelianceRetailFo(profile);
  const field=fieldCleaningScope(profile);
  if(field){
    const page=Number(filters.page||1),limit=Number(filters.limit||20);
    if(!Number.isSafeInteger(page)||page<1||page>1000||!Number.isSafeInteger(limit)||limit<1||limit>50)throw clientDeepCleaningError(400,'invalid_pagination','Invalid store page.');
    if(filters.zone_id)throw clientDeepCleaningError(400,'invalid_zone','Choose a store from your assigned states.');
    const q=text(filters.q).replace(/[^\p{L}\p{N} -]/gu,' ').slice(0,80).trim();
    let query=client.from('reliance_retail_store_master').select(storeSelect(),{count:'exact'}).in('state',field.states).eq('status','Active').order('store_code').order('id').range((page-1)*limit,page*limit-1);
    if(q)query=query.or(`store_code.ilike.%${q}%,store_name.ilike.%${q}%`);
    const {data,error,count}=await query;if(error)throw error;
    if((data||[]).some(s=>!field.states.includes(s.state)||s.status!=='Active'||!fieldCleaningUuid(s.id)))throw clientDeepCleaningError(503,'cleaning_scope_unverified','Store scope could not be verified.');
    return {rows:(data||[]).map(serializeRelianceRetailStore),zones:[],zone_required:false,pagination:{page,limit,total:count??data?.length??0}};
  }
  const states=retailFoStateValues(profile.state);
  const limit=Math.max(1,Math.min(Number(filters.limit||20),50)),page=Math.max(1,Number(filters.page||1));
  if(!states.length)return {rows:[],zones:[],zone_required:true,pagination:{page,limit,total:0}};
  // Only TN/PY keep their existing zone picker. Other states must not depend
  // on zone data or a zone selection cached by an older mobile client.
  const retainsZonePicker = ['TN', 'PY'].includes(retailFoStateKey(profile.state));
  const zones=retainsZonePicker ? await loadRetailStateZones(client,profile) : [];
  const from=(page-1)*limit,to=from+limit-1,q=safeSearchTerm(filters.q);
  const requestedZone=retainsZonePicker ? nullableText(filters.zone_id) : null;
  if(requestedZone&&!zones.some(zone=>zone.id===requestedZone))throw clientDeepCleaningError(403,'unauthorized_zone','Select a Zone in your authorized state.');
  let query=client.from('reliance_retail_store_master')
    .select(storeSelect(),{count:'exact'}).in('state',states).eq('status','Active')
    .order('store_code',{ascending:true}).range(from,to);
  if(requestedZone)query=query.eq('zone_id',requestedZone);
  if(q)query=query.or(`store_code.ilike.%${q}%,store_name.ilike.%${q}%`);
  const {data,error,count}=await query;
  if(error)throw error;
  const rows=(data||[])
    .filter(store=>retailFoStateAllows(profile.state,store.state))
    .map(store=>{const zone=zones.find(z=>z.id===store.zone_id);
      return serializeRelianceRetailStore({...store,zone_code:zone?.zone_code||store.zone_code,
        zone_name:zone?.zone_name||store.zone_name});});
  return {rows,zones,zone_required:false,pagination:{page,limit,total:count??rows.length}};
}

function requireSupportedScheduledWrite(submission, payload = {}) {
  if (!submission.schedule_id || submission.metadata?.contract_version === CLEANING_CONTRACT ||
      (submission.metadata?.contract_version != null && submission.metadata.contract_version !== 'retail-cleaning.v1') ||
      (payload.schedule_id != null && payload.schedule_id !== submission.schedule_id)) {
    throw clientDeepCleaningError(409, 'cleaning_upgrade_required',
      'Unsupported legacy draft. Keep the original record; no direct-write fallback is available.');
  }
}

export async function createClientDeepCleaningSubmission(client, profile, payload = {}) {
  assertRelianceRetailFo(profile);
  if (payload.schedule_id && fieldCleaningScope(profile)) throw clientDeepCleaningError(403,'scheduled_executor_required','This scheduled activity belongs to its assigned FO; use independent Deep Cleaning for actual field work.');
  if (payload.schedule_id) {
    return scheduledCleaningCommand(client, profile, 'begin', payload);
  }
  rejectScheduledWrite(payload);
  const requestId = cleaningUuid(payload.request_id, 'draft request_id');
  const date = actualCleaningDate(payload.deep_cleaning_date);
  if (payload.evidence_format != null && payload.evidence_format !== 'paired_v1') {
    throw clientDeepCleaningError(409, 'cleaning_upgrade_required', 'Before/After paired evidence is required.');
  }
  const draft = validateDraftPayload(payload, {requireStore: true});
  const store = await loadRelianceRetailStore(client, profile, draft.storeCode, payload.retail_store_id);
  const saved = await cleaningCommand(client, profile, 'begin', {
    request_id: requestId, retail_store_id: store.id, store_code: store.store_code,
    deep_cleaning_date: date, evidence_format: 'paired_v1',
    vendor_name: draft.vendorName, remarks: draft.remarks,
  });
  // A replay may contain a later user-edited date; the immutable creation
  // request is checked in SQL. Never override that current server draft here.
  if (saved.request_id !== requestId || saved.retail_store_id !== store.id || saved.metadata?.evidence_format !== 'paired_v1') {
    throw clientDeepCleaningError(503, 'cleaning_contract_unavailable', 'The paired draft contract could not be confirmed. Keep the request identity.');
  }
  return saved;
}

export async function listClientDeepCleaningSubmissions(client, profile, filters = {}) {
  const actor = assertRelianceRetailFo(profile);
  const field=fieldCleaningScope(profile);
  if(field&&(!Number.isSafeInteger(Number(filters.page||1))||Number(filters.page||1)<1||Number(filters.page||1)>10000||!Number.isSafeInteger(Number(filters.limit||25))||Number(filters.limit||25)<1||Number(filters.limit||25)>100))throw clientDeepCleaningError(400,'invalid_pagination','Invalid report page.');
  const limit = Math.max(1, Math.min(Number(filters.limit || 25), 100));
  const page = Math.max(1, Number(filters.page || 1));
  const from = (page - 1) * limit;
  const to = from + limit - 1;
  let query = client
    .from('client_deep_cleaning_submissions')
    .select(submissionSelect(), { count: 'exact' })
    .eq('submitted_by_user_id', actor.userId)
    .order('created_at', { ascending: false })
    .range(from, to);
  if(field)query=query.eq('submitted_by_employee_code',actor.employeeCode).eq('business','Reliance Retail').in('state',field.states).is('schedule_id',null).eq('metadata->>contract_version',CLEANING_CONTRACT);
  if (filters.status) query = query.eq('status', text(filters.status));
  if (filters.store_code) query = field?query.eq('store_code',text(filters.store_code)):query.ilike('store_code', text(filters.store_code));
  if (filters.from) query = query.gte('deep_cleaning_date', validateDate(filters.from));
  if (filters.to) query = query.lte('deep_cleaning_date', validateDate(filters.to));
  const { data, error, count } = await query;
  if (error) throw error;
  if(field)await assertFieldCleaningCanonicalStores(client,field,data||[],CLEANING_CONTRACT);
  return { rows: data || [], pagination: { page, limit, total: count || 0 } };
}

export async function loadOwnedSubmission(client, profile, submissionId, { includeUploads = false } = {}) {
  const actor = assertRelianceRetailFo(profile);
  const id = nullableText(submissionId);
  if (!id) throw clientDeepCleaningError(400, 'submission_id_required', 'Submission ID is required.');
  const { data, error } = await client
    .from('client_deep_cleaning_submissions')
    .select(submissionSelect())
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.submitted_by_user_id !== actor.userId) {
    throw clientDeepCleaningError(404, 'submission_not_found', 'Deep Cleaning submission was not found.');
  }
  const field=fieldCleaningScope(profile);
  if(field)await assertFieldCleaningCanonicalStores(client,field,[data],CLEANING_CONTRACT);
  if (data.metadata?.contract_version === CLEANING_CONTRACT &&
      (data.schedule_id || data.metadata?.source === 'retail-cleaning.v1')) rejectScheduledWrite({}, data);
  // Metadata keeps pre-migration ad-hoc payloads readable without selecting missing columns.
  if (data.schedule_id || data.metadata?.source === 'retail-cleaning.v1') {
    const scheduled = await scheduledCleaningCommand(client, profile, 'validate', { submission_id: data.id });
    Object.assign(data, scheduled);
  }
  if (!includeUploads) return data;
  const { data: uploads, error: uploadError } = await client
    .from('client_deep_cleaning_uploads')
    .select(uploadSelect())
    .eq('submission_id', data.id)
    .order('sequence_no', { ascending: true })
    .order('created_at', { ascending: true });
  if (uploadError) throw uploadError;
  if(field&&(uploads||[]).some(u=>u.uploaded_by_user_id!==actor.userId||u.submission_id!==data.id||u.storage_bucket!==CLIENT_DEEP_CLEANING_BUCKET||!u.storage_path?.startsWith(expectedStoragePrefix(data))))throw clientDeepCleaningError(403,'evidence_not_authorized','Evidence is outside this owned report.');
  return { ...data, uploads: uploads || [] };
}

export async function updateClientDeepCleaningDraft(client, profile, submissionId, payload = {}) {
  const existing = await loadOwnedSubmission(client, profile, submissionId);
  if (existing.metadata?.contract_version !== CLEANING_CONTRACT) {
    requireSupportedScheduledWrite(existing, payload);
    if (!DRAFT_STATUSES.has(existing.status)) {
      throw clientDeepCleaningError(409, 'submitted_record_locked', 'Submitted Deep Cleaning records cannot be edited.');
    }
    const patch = validateDraftPayload(payload);
    if (existing.schedule_id && ((payload.store_code && text(payload.store_code).toUpperCase() !== text(existing.store_code).toUpperCase()) || (payload.deep_cleaning_date && payload.deep_cleaning_date !== existing.deep_cleaning_date))) {
      throw clientDeepCleaningError(409, 'scheduled_fields_locked', 'Store and date are controlled by the schedule.');
    }
    const update = {};
    if (Object.prototype.hasOwnProperty.call(payload, 'store_code')) {
      if (!patch.storeCode) throw clientDeepCleaningError(400, 'store_code_required', 'Store code is required.');
      const store = await loadRelianceRetailStore(client, profile, patch.storeCode);
      Object.assign(update, storeSnapshot(store));
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'deep_cleaning_date')) update.deep_cleaning_date = patch.deepCleaningDate;
    if (Object.prototype.hasOwnProperty.call(payload, 'vendor_name')) update.vendor_name = patch.vendorName;
    if (Object.prototype.hasOwnProperty.call(payload, 'remarks')) update.remarks = patch.remarks;
    if (!Object.keys(update).length) return existing;
    const { data, error } = await client
      .from('client_deep_cleaning_submissions')
      .update(update)
      .eq('id', existing.id)
      .eq('submitted_by_user_id', existing.submitted_by_user_id)
      .select(submissionSelect())
      .single();
    if (error) throw error;
    return data;
  }
  rejectScheduledWrite(payload, existing);
  if (!DRAFT_STATUSES.has(existing.status)) {
    throw clientDeepCleaningError(409, 'submitted_record_locked', 'Submitted Deep Cleaning records cannot be edited.');
  }
  if (payload.store_code != null && text(payload.store_code) !== existing.store_code) {
    throw clientDeepCleaningError(409, 'draft_store_locked', 'Keep this evidence with its original store.');
  }
  await loadRelianceRetailStore(client, profile, existing.store_code, existing.retail_store_id);
  const patch = {};
  if (Object.hasOwn(payload, 'deep_cleaning_date')) patch.deep_cleaning_date = actualCleaningDate(payload.deep_cleaning_date);
  for (const field of ['vendor_name', 'remarks']) if (Object.hasOwn(payload, field)) patch[field] = nullableText(payload[field]);
  return cleaningCommand(client, profile, 'update', {submission_id: existing.id, ...patch});
}

export function buildClientDeepCleaningStoragePath({ submission, uploadType, mimeType, id = randomUUID() }) {
  const extension = extensionForMime(mimeType);
  return [
    'deep-cleaning',
    'reliance-retail',
    sanitizePathPart(submission.store_code, 'store'),
    sanitizePathPart(submission.id, 'submission'),
    uploadType === 'checklist' || uploadType === 'document' ? 'documents' : uploadType,
    `${sanitizePathPart(id, 'upload')}.${extension}`,
  ].join('/');
}

function expectedStoragePrefix(submission) {
  return `deep-cleaning/reliance-retail/${sanitizePathPart(submission.store_code, 'store')}/${sanitizePathPart(submission.id, 'submission')}/`;
}

export async function createClientDeepCleaningUploadUrl(client, profile, submissionId, payload = {}) {
  const submission = await loadOwnedSubmission(client, profile, submissionId);
  if (submission.metadata?.contract_version !== CLEANING_CONTRACT) {
    requireSupportedScheduledWrite(submission, payload);
    const actor = assertRelianceRetailFo(profile);
    if (!DRAFT_STATUSES.has(submission.status)) {
      throw clientDeepCleaningError(409, 'submitted_record_locked', 'Uploads cannot be added to a submitted Deep Cleaning record.');
    }
    const upload = validateUploadInput(payload);
    pairMetadata(payload, submission, upload.uploadType);
    if (payload.request_id && !payload.upload_id) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text(payload.request_id))) throw clientDeepCleaningError(400,'invalid_upload_request','A UUID upload request ID is required.');
      const storagePath=buildClientDeepCleaningStoragePath({submission,uploadType:upload.uploadType,mimeType:upload.mimeType,id:text(payload.request_id)});
      const {data:intent,error}=await client.rpc('rpc_client_cleaning_upload_intent_v1',{
        p_actor:profile.id,p_auth:actor.userId,p_submission:submission.id,p_request:text(payload.request_id),
        p_upload:{upload_type:upload.uploadType,mime_type:upload.mimeType,file_size:upload.fileSize,original_filename:upload.originalFilename,storage_path:storagePath,pair_id:nullableText(payload.pair_id),pair_order:Number(payload.pair_order||0)},
      });
      if(error) throw clientDeepCleaningError(error.code==='42501'?403:error.code==='22023'?400:error.code==='23505'?409:503,'upload_intent_rejected',error.code==='42501'?'Upload access denied.':error.code==='23505'?'Upload request ID was reused for another file.':'Compatible upload delivery is required.');
      const signed=await withCombinedReleaseOperation(client,profile.id,'storage:cleaning-upload-grant',()=>client.storage.from(CLIENT_DEEP_CLEANING_BUCKET).createSignedUploadUrl(intent.storage_path,{contentType:intent.mime_type}));
      if(signed.error)throw signed.error;
      return {upload_id:intent.id,storage_bucket:intent.storage_bucket,storage_path:intent.storage_path,signed_url:signed.data.signedUrl,upload_type:intent.upload_type,mime_type:intent.mime_type,max_file_size:CLIENT_DEEP_CLEANING_MAX_BYTES};
    }
    if (payload.upload_id) {
      const {data:intent,error}=await client.from('client_deep_cleaning_uploads').select(uploadSelect()).eq('id',text(payload.upload_id)).eq('submission_id',submission.id).maybeSingle();
      if(error)throw error;
      if(!intent || intent.uploaded_by_user_id!==actor.userId || intent.upload_type!==upload.uploadType || intent.mime_type!==upload.mimeType || Number(intent.file_size)!==upload.fileSize || intent.storage_bucket!==CLIENT_DEEP_CLEANING_BUCKET || !intent.storage_path.startsWith(expectedStoragePrefix(submission))) throw clientDeepCleaningError(403,'upload_intent_mismatch','Owned matching upload intent required.');
      const signed=await withCombinedReleaseOperation(client,profile.id,'storage:cleaning-upload-grant',()=>client.storage.from(CLIENT_DEEP_CLEANING_BUCKET).createSignedUploadUrl(intent.storage_path,{contentType:intent.mime_type}));
      if(signed.error)throw signed.error;
      return {upload_id:intent.id,storage_bucket:intent.storage_bucket,storage_path:intent.storage_path,signed_url:signed.data.signedUrl,upload_type:intent.upload_type,mime_type:intent.mime_type,max_file_size:CLIENT_DEEP_CLEANING_MAX_BYTES};
    }
    const { count, error: countError } = await client
      .from('client_deep_cleaning_uploads')
      .select('id', { count: 'exact', head: true })
      .eq('submission_id', submission.id)
      .eq('upload_type', upload.uploadType);
    if (countError) throw countError;
    const storagePath = buildClientDeepCleaningStoragePath({
      submission,
      uploadType: upload.uploadType,
      mimeType: upload.mimeType,
    });
    const { data: intent, error: intentError } = await client
      .from('client_deep_cleaning_uploads')
      .insert({
        submission_id: submission.id,
        upload_type: upload.uploadType,
        storage_bucket: CLIENT_DEEP_CLEANING_BUCKET,
        storage_path: storagePath,
        original_filename: upload.originalFilename,
        mime_type: upload.mimeType,
        file_size: upload.fileSize,
        sequence_no: (count || 0) + 1,
        uploaded_by_user_id: actor.userId,
        upload_status: 'pending',
        uploaded_at: null,
        metadata: { source: 'client_deep_cleaning_api_v1', intent_created_at: new Date().toISOString(), ...(payload.pair_id ? {pair_id: text(payload.pair_id), pair_order: Number(payload.pair_order || 0)} : {}) },
      })
      .select(uploadSelect())
      .single();
    if (intentError) throw intentError;
    const { data, error } = await withCombinedReleaseOperation(client,profile.id,'storage:cleaning-upload-grant',()=>client.storage
      .from(CLIENT_DEEP_CLEANING_BUCKET)
      .createSignedUploadUrl(storagePath, { contentType: upload.mimeType }));
    if (error) {
      await client
        .from('client_deep_cleaning_uploads')
        .delete()
        .eq('id', intent.id)
        .eq('upload_status', 'pending');
      throw error;
    }
    if (submission.status === 'draft') {
      await client
        .from('client_deep_cleaning_submissions')
        .update({ status: 'uploading' })
        .eq('id', submission.id)
        .eq('status', 'draft');
    }
    return {
      upload_id: intent.id,
      storage_bucket: CLIENT_DEEP_CLEANING_BUCKET,
      storage_path: storagePath,
      signed_url: data?.signedUrl,
      token: data?.token,
      upload_type: upload.uploadType,
      mime_type: upload.mimeType,
      max_file_size: CLIENT_DEEP_CLEANING_MAX_BYTES,
    };
  }
  assertRelianceRetailFo(profile);
  rejectScheduledWrite(payload, submission);
  if (!DRAFT_STATUSES.has(submission.status)) {
    throw clientDeepCleaningError(409, 'submitted_record_locked', 'Submitted evidence is read-only.');
  }
  await loadRelianceRetailStore(client, profile, submission.store_code, submission.retail_store_id);
  const upload = validateUploadInput(payload);
  const requestId = cleaningUuid(payload.request_id, 'upload request_id');
  const comparison = pairMetadata(payload, {metadata: {evidence_format: 'paired_v1'}}, upload.uploadType);
  if (comparison.pair_id) comparison.pair_id = cleaningUuid(comparison.pair_id, 'pair_id');
  const expectedPath = buildClientDeepCleaningStoragePath({submission, uploadType: upload.uploadType, mimeType: upload.mimeType, id: requestId});
  const intent = await cleaningCommand(client, profile, 'intent', {
    submission_id: submission.id, request_id: requestId,
    upload_id: payload.upload_id ? cleaningUuid(payload.upload_id, 'upload_id') : null,
    upload_type: upload.uploadType, mime_type: upload.mimeType, file_size: upload.fileSize,
    original_filename: upload.originalFilename, ...comparison,
    storage_path: expectedPath,
  });
  if (intent.storage_bucket !== CLIENT_DEEP_CLEANING_BUCKET ||
      intent.storage_path !== expectedPath || intent.submission_id !== submission.id ||
      intent.uploaded_by_user_id !== profile.auth_user_id || intent.mime_type !== upload.mimeType ||
      Number(intent.file_size) !== upload.fileSize || intent.upload_type !== upload.uploadType ||
      intent.metadata?.request_id !== requestId || (payload.upload_id && intent.id !== payload.upload_id)) {
    throw clientDeepCleaningError(503, 'cleaning_contract_unavailable', 'Server-issued evidence identity could not be confirmed.');
  }
  // Keep the intent when grant issuance fails. The same request recovers it.
  const result = await withCombinedReleaseOperation(client, profile.id, 'storage:cleaning-upload-grant', () =>
    client.storage.from(CLIENT_DEEP_CLEANING_BUCKET).createSignedUploadUrl(intent.storage_path, {contentType: intent.mime_type, upsert: false}));
  if (result.error) throw result.error;
  return {upload_id: intent.id, storage_bucket: intent.storage_bucket, storage_path: intent.storage_path,
    signed_url: result.data?.signedUrl, upload_type: intent.upload_type, mime_type: intent.mime_type,
    max_file_size: CLIENT_DEEP_CLEANING_MAX_BYTES};
}

function storageDirectoryAndName(path) {
  const clean = text(path).replace(/^\/+/, '');
  const slash = clean.lastIndexOf('/');
  if (slash < 0) return { directory: '', name: clean };
  return { directory: clean.slice(0, slash), name: clean.slice(slash + 1) };
}

export async function verifyClientDeepCleaningStorageObject(client, bucket, path, expectedSize = null, expectedMime = null) {
  const cleanBucket = nullableText(bucket);
  const cleanPath = nullableText(path);
  if (cleanBucket !== CLIENT_DEEP_CLEANING_BUCKET || !cleanPath) {
    throw clientDeepCleaningError(400, 'invalid_storage_path', 'A valid Deep Cleaning storage path is required.');
  }
  const { directory, name } = storageDirectoryAndName(cleanPath);
  const { data, error } = await client.storage
    .from(cleanBucket)
    .list(directory, { limit: 100, search: name });
  if (error) throw error;
  const object = (data || []).find((item) => item?.name === name);
  if (!object) {
    throw clientDeepCleaningError(409, 'storage_object_missing', 'Uploaded evidence file was not found in storage.');
  }
  const objectSize = Number(object.size ?? object.metadata?.size ?? object.metadata?.contentLength ?? 0);
  if (!Number.isSafeInteger(objectSize) || objectSize < 1 || objectSize > CLIENT_DEEP_CLEANING_MAX_BYTES || (expectedSize != null && objectSize !== expectedSize)) {
    throw clientDeepCleaningError(409, 'storage_object_size_mismatch', 'Uploaded evidence file size does not match the upload intent.');
  }
  const storedMime=text(object.metadata?.mimetype || object.metadata?.contentType).toLowerCase();
  if(expectedMime && storedMime && storedMime!==text(expectedMime).toLowerCase()) throw clientDeepCleaningError(409,'storage_object_mime_mismatch','Uploaded evidence MIME type does not match its intent.');
  return object;
}

export async function completeClientDeepCleaningUpload(client, profile, submissionId, payload = {}) {
  const submission = await loadOwnedSubmission(client, profile, submissionId);
  if (submission.metadata?.contract_version !== CLEANING_CONTRACT) {
    requireSupportedScheduledWrite(submission, payload);
    const actor = assertRelianceRetailFo(profile);
    if (!DRAFT_STATUSES.has(submission.status)) {
      throw clientDeepCleaningError(409, 'submitted_record_locked', 'Uploads cannot be completed for a submitted Deep Cleaning record.');
    }
    const upload = validateUploadInput(payload);
    const storageBucket = nullableText(payload.storage_bucket) || CLIENT_DEEP_CLEANING_BUCKET;
    const storagePath = nullableText(payload.storage_path);
    if (storageBucket !== CLIENT_DEEP_CLEANING_BUCKET || !storagePath) {
      throw clientDeepCleaningError(400, 'invalid_storage_path', 'A valid Deep Cleaning storage path is required.');
    }
    const expectedPrefix = expectedStoragePrefix(submission);
    if (!storagePath.startsWith(expectedPrefix)) {
      throw clientDeepCleaningError(403, 'storage_path_forbidden', 'Storage path is outside this submission.');
    }
    const uploadId = nullableText(payload.upload_id);
    if (!uploadId) {
      throw clientDeepCleaningError(400, 'upload_id_required', 'Upload completion requires a server-issued upload ID.');
    }
    const { data: intent, error: intentError } = await client
      .from('client_deep_cleaning_uploads')
      .select(uploadSelect())
      .eq('id', uploadId)
      .eq('submission_id', submission.id)
      .maybeSingle();
    if (intentError) throw intentError;
    if (!intent || intent.uploaded_by_user_id !== actor.userId) {
      throw clientDeepCleaningError(404, 'upload_intent_not_found', 'Upload intent was not found for this submission.');
    }
    if (intent.upload_type !== upload.uploadType || intent.storage_bucket !== storageBucket || intent.storage_path !== storagePath) {
      throw clientDeepCleaningError(409, 'upload_intent_mismatch', 'Upload completion does not match the issued upload intent.');
    }
    if (intent.mime_type !== upload.mimeType || Number(intent.file_size) !== upload.fileSize) {
      throw clientDeepCleaningError(409, 'upload_intent_file_mismatch', 'Uploaded evidence metadata does not match the upload intent.');
    }
    if (intent.upload_status === 'uploaded') return intent;
    await verifyClientDeepCleaningStorageObject(client, storageBucket, storagePath, upload.fileSize, upload.mimeType);
    const { data, error } = await client
      .from('client_deep_cleaning_uploads')
      .update({
        upload_status: 'uploaded',
        uploaded_at: new Date().toISOString(),
        metadata: {
          ...(intent.metadata && typeof intent.metadata === 'object' ? intent.metadata : {}),
          completed_at: new Date().toISOString(),
          source: 'client_deep_cleaning_api_v1',
        },
      })
      .eq('id', intent.id)
      .eq('upload_status', 'pending')
      .select(uploadSelect())
      .maybeSingle();
    if (error) throw error;
    if(!data){
      const replay=await client.from('client_deep_cleaning_uploads').select(uploadSelect()).eq('id',intent.id).eq('submission_id',submission.id).maybeSingle();
      if(replay.error)throw replay.error;
      if(replay.data?.upload_status==='uploaded' && replay.data.uploaded_by_user_id===actor.userId && replay.data.storage_path===storagePath) return replay.data;
      throw clientDeepCleaningError(409,'upload_state_changed','Upload state changed. Refresh before retrying.');
    }
    return data;
  }
  rejectScheduledWrite(payload, submission);
  const upload = validateUploadInput(payload);
  // SQL locks the parent, verifies intent and Storage metadata, and replays the
  // same completion atomically. Never mark evidence uploaded from client claims.
  return cleaningCommand(client, profile, 'complete', {
    submission_id: submission.id, upload_id: cleaningUuid(payload.upload_id, 'upload_id'),
    upload_type: upload.uploadType, mime_type: upload.mimeType, file_size: upload.fileSize,
    storage_bucket: payload.storage_bucket, storage_path: payload.storage_path,
  });
}

export async function deleteClientDeepCleaningUpload(client, profile, submissionId, uploadId) {
  const submission = await loadOwnedSubmission(client, profile, submissionId);
  if (submission.metadata?.contract_version !== CLEANING_CONTRACT) {
    requireSupportedScheduledWrite(submission, {});
    if (!DRAFT_STATUSES.has(submission.status)) {
      throw clientDeepCleaningError(409, 'submitted_record_locked', 'Submitted Deep Cleaning uploads cannot be deleted.');
    }
    const { data: upload, error: loadError } = await client
      .from('client_deep_cleaning_uploads')
      .select(uploadSelect())
      .eq('id', uploadId)
      .eq('submission_id', submission.id)
      .maybeSingle();
    if (loadError) throw loadError;
    const actor = assertRelianceRetailFo(profile);
    if (!upload) {
      const replay=await client.from('evidence_storage_retirements').select('*')
        .eq('bucket',CLIENT_DEEP_CLEANING_BUCKET).eq('evidence_id',uploadId).eq('parent_id',submission.id).eq('owner_id',actor.userId).maybeSingle();
      if(replay.error) throw replay.error;
      if(!replay.data || !replay.data.path?.startsWith(expectedStoragePrefix(submission))) throw clientDeepCleaningError(404,'upload_not_found','Upload was not found.');
      await removeRetiredEvidenceObject(client,{bucket:CLIENT_DEEP_CLEANING_BUCKET,path:replay.data.path,evidenceId:uploadId,parentId:submission.id,ownerId:actor.userId});
      return {id:uploadId,storage_path:replay.data.path};
    }
    if (upload.uploaded_by_user_id !== actor.userId || upload.storage_bucket !== CLIENT_DEEP_CLEANING_BUCKET || !upload.storage_path?.startsWith(expectedStoragePrefix(submission))) {
      throw clientDeepCleaningError(409,'invalid_storage_path','Owned server-issued evidence is required.');
    }
    // The database locks the parent and permanently retires the path atomically
    // with this DELETE. Never remove Storage based on an earlier draft read.
    const deleted = await client
      .from('client_deep_cleaning_uploads')
      .delete()
      .eq('id', upload.id)
      .eq('submission_id', submission.id)
      .select(uploadSelect())
      .maybeSingle();
    if (deleted.error) throw deleted.error;
    if (!deleted.data || deleted.data.storage_path !== upload.storage_path || deleted.data.storage_bucket !== upload.storage_bucket || deleted.data.uploaded_by_user_id !== actor.userId) {
      throw clientDeepCleaningError(409,'evidence_delete_unconfirmed','Evidence deletion was not confirmed. Storage retained.');
    }
    await removeRetiredEvidenceObject(client,{bucket:upload.storage_bucket,path:upload.storage_path,evidenceId:upload.id,parentId:submission.id,ownerId:actor.userId});
    return { id: upload.id, storage_path: upload.storage_path };
  }
  rejectScheduledWrite({}, submission);
  const retired = await cleaningCommand(client, profile, 'retire', {
    submission_id: submission.id, upload_id: cleaningUuid(uploadId, 'upload_id'),
  });
  await removeRetiredEvidenceObject(client, {bucket: retired.storage_bucket, path: retired.storage_path,
    evidenceId: uploadId, parentId: submission.id, ownerId: profile.auth_user_id});
  return {id: uploadId, storage_path: retired.storage_path};
}

export async function createClientDeepCleaningUploadViewUrl(client, profile, submissionId, uploadId) {
  const submission = await loadOwnedSubmission(client, profile, submissionId);
  const { data: upload, error: loadError } = await client
    .from('client_deep_cleaning_uploads')
    .select(uploadSelect())
    .eq('id', uploadId)
    .eq('submission_id', submission.id)
    .maybeSingle();
  if (loadError) throw loadError;
  if (!upload) {
    throw clientDeepCleaningError(404, 'upload_not_found', 'Upload was not found.');
  }
  const field=fieldCleaningScope(profile);
  if(field&&(upload.uploaded_by_user_id!==field.userId||upload.submission_id!==submission.id))throw clientDeepCleaningError(403,'evidence_not_authorized','Evidence is outside this owned report.');
  if (upload.upload_status !== 'uploaded') {
    throw clientDeepCleaningError(409, 'upload_not_ready', 'Upload is not ready to view.');
  }
  if (upload.storage_bucket !== CLIENT_DEEP_CLEANING_BUCKET || !upload.storage_path) {
    throw clientDeepCleaningError(409, 'invalid_storage_path', 'Upload storage path is invalid.');
  }
  if (!upload.storage_path.startsWith(expectedStoragePrefix(submission))) {
    throw clientDeepCleaningError(409, 'storage_path_forbidden', 'Upload storage path is outside this submission.');
  }
  await verifyClientDeepCleaningStorageObject(
    client,
    upload.storage_bucket,
    upload.storage_path,
    Number(upload.file_size),
  );
  const { data, error } = await client.storage
    .from(CLIENT_DEEP_CLEANING_BUCKET)
    .createSignedUrl(upload.storage_path, CLIENT_DEEP_CLEANING_VIEW_URL_TTL_SECONDS);
  if (error) throw error;
  return {
    upload_id: upload.id,
    signed_url: data?.signedUrl,
    expires_in: CLIENT_DEEP_CLEANING_VIEW_URL_TTL_SECONDS,
    expires_at: new Date(Date.now() + CLIENT_DEEP_CLEANING_VIEW_URL_TTL_SECONDS * 1000).toISOString(),
  };
}

export async function submitClientDeepCleaningSubmission(client, profile, submissionId, payload = {}) {
  const submission = await loadOwnedSubmission(client, profile, submissionId, { includeUploads: true });
  if (submission.metadata?.contract_version !== CLEANING_CONTRACT) {
    requireSupportedScheduledWrite(submission, payload);
    if (submission.schedule_id) {
      const outcome = payload.outcome === 'NotDone' ? 'Not Done' : payload.outcome;
      if (!['Completed', 'Not Done'].includes(outcome)) throw clientDeepCleaningError(400, 'invalid_outcome', 'Select Done or Not Done.');
      const reason = nullableText(payload.not_done_reason);
      if (outcome === 'Not Done' && !reason) throw clientDeepCleaningError(400, 'not_done_reason_required', 'A reason is required when cleaning is Not Done.');
      if (submission.status === 'submitted') {
        if (submission.final_outcome !== outcome) throw clientDeepCleaningError(409, 'outcome_already_saved', 'The saved outcome cannot be changed.');
        return submission;
      }
      if (outcome === 'Completed') {
        assertScheduledCleaningEvidence(submission);
        await Promise.all(submission.uploads.filter(u => u.upload_status === 'uploaded').map(u => verifyClientDeepCleaningStorageObject(client, u.storage_bucket, u.storage_path, Number(u.file_size), u.mime_type)));
      }
      const saved = await scheduledCleaningCommand(client, profile, 'finalize', {
        submission_id: submission.id, outcome, not_done_reason: outcome === 'Not Done' ? reason : null,
      });
      return { ...saved, uploads: submission.uploads };
    }
  }
  rejectScheduledWrite(payload, submission);
  if (submission.final_outcome === 'Not Done') {
    throw clientDeepCleaningError(409, 'cleaning_upgrade_required', 'Not Done is not actual completed work.');
  }
  // SQL replays submitted independent records without changing their timestamp.
  if (submission.status !== 'submitted') {
    actualCleaningDate(submission.deep_cleaning_date);
    const store = await loadRelianceRetailStore(client, profile, submission.store_code, submission.retail_store_id);
    if (store.id !== submission.retail_store_id) throw clientDeepCleaningError(403, 'store_not_authorized', 'Store identity changed.');
    for (const upload of submission.uploads) {
      validateUploadInput(upload);
      if (upload.uploaded_by_user_id !== profile.auth_user_id || upload.storage_bucket !== CLIENT_DEEP_CLEANING_BUCKET ||
          !upload.storage_path?.startsWith(expectedStoragePrefix(submission))) {
        throw clientDeepCleaningError(403, 'evidence_not_authorized', 'Owned server-issued evidence is required.');
      }
    }
    assertCompleteComparisonPairs({...submission, metadata: {...submission.metadata, evidence_format: 'paired_v1'}}, submission.uploads);
    assertScheduledCleaningEvidence(submission);
    await Promise.all(submission.uploads.map(upload => verifyClientDeepCleaningStorageObject(
      client, upload.storage_bucket, upload.storage_path, Number(upload.file_size), upload.mime_type)));
  }
  const saved = await cleaningCommand(client, profile, 'finalize', {submission_id: submission.id});
  if (saved.deep_cleaning_date !== submission.deep_cleaning_date || saved.status !== 'submitted' || !saved.submitted_at) {
    throw clientDeepCleaningError(503, 'cleaning_contract_unavailable', 'Finalization contract did not preserve the actual date. Refresh this report.');
  }
  return {...saved, uploads: submission.uploads};
}

// Application boundary defense; the pending SQL patch adds the same document
// invariant inside the installed atomic finalizer for concurrent requests.
export function assertScheduledCleaningEvidence(submission) {
  const uploads = submission.uploads || [];
  if (uploads.some(u => u.upload_status !== 'uploaded')) throw clientDeepCleaningError(409, 'incomplete_uploads', 'Complete or remove unfinished uploads before Done.');
  for (const [kind, code] of [['before', 'before_upload_required'], ['after', 'after_upload_required']]) {
    if (!uploads.some(u => u.upload_type === kind)) throw clientDeepCleaningError(400, code, 'At least one ' + kind + ' photograph is required.');
  }
  const documents = uploads.filter(u => ['document', 'checklist'].includes(u.upload_type));
  if (documents.length !== 1 || !['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(documents[0].mime_type)) {
    throw clientDeepCleaningError(400, 'single_supporting_document_required', 'Exactly one supporting image or PDF is required.');
  }
  assertCompleteComparisonPairs(submission, uploads);
}
