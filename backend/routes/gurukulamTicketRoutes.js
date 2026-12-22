import express from 'express';
import sharp from 'sharp';
import { createHash, randomBytes } from 'node:crypto';
import { mountGurukulamClientReview } from './gurukulamClientReview.js';

export const GURUKULAM_TICKET_PATH = '/api/client-ticketing/gurukulam';
const SURFACES = new Set(['requester', 'fo', 'head-office']);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

function schoolPhone(value) {
  if (typeof value !== 'string' || !/^(?:\+91)?\d{10}$/.test(value.trim())) {
    throw invalid('Enter your 10-digit registered mobile number.');
  }
  return '+91' + value.trim().slice(-10);
}

function invalid(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function uuid(value, message) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid(message);
  return value;
}

function requiredText(value, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > 2000) throw invalid(`Enter ${label} of up to 2,000 characters.`);
  return text;
}

export async function photoForStorage(value, required = false) {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || !value || value.length > Math.ceil(MAX_PHOTO_BYTES / 3) * 4
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw invalid('Choose a JPEG or PNG photo up to 2 MB.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > MAX_PHOTO_BYTES || bytes.toString('base64') !== value) {
    throw invalid('Choose a JPEG or PNG photo up to 2 MB.');
  }
  try {
    const image = sharp(bytes, { limitInputPixels: 20_000_000 });
    const metadata = await image.metadata();
    if (!['jpeg', 'png'].includes(metadata.format)) throw new Error('Unsupported format');
    const jpeg = await image.rotate().resize({
      width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    if (jpeg.length > MAX_PHOTO_BYTES) throw new Error('Photo too large');
    return jpeg.toString('base64');
  } catch {
    throw invalid('The photo could not be read. Choose a JPEG or PNG photo up to 2 MB.');
  }
}

const DEVICE_SESSION = /^apgd_[0-9a-f]{64}$/;

export function createGurukulamTicketRouter({
  anonClient, serviceClient, phoneAuth, pilotSchool, deviceEnrollment = false, adminDemo = false,
  visitChecklist = process.env.ENABLE_GURUKULAM_VISIT_CHECKLIST === 'true',
}) {
  if (deviceEnrollment && !pilotSchool) {
    throw new Error('Gurukulam device enrollment requires a configured pilot school.');
  }
  const router = express.Router();
  async function requesterAuth(action, phone = null, actor = null, token = null) {
    const result = await serviceClient.rpc('gurukulam_requester_auth', {
      action, phone, actor, token_hash: token == null ? null : hashToken(token),
    });
    if (result.error) throw Object.assign(new Error('School sign-in is temporarily unavailable.'), { status: 503 });
    return result.data && (!pilotSchool || result.data.school_code === pilotSchool) ? result.data : null;
  }

  async function requesterDevice(action, token, phone = null, code = null) {
    const { data, error } = await serviceClient.rpc('gurukulam_requester_device', {
      action, pilot_school: pilotSchool, session_digest: hashToken(token),
      registered_phone: phone, enrollment_digest: code === null ? null : hashToken(code),
    });
    if (error) {
      throw Object.assign(new Error('Device enrollment is temporarily unavailable.'), { status: 503 });
    }
    return data?.school_code === pilotSchool ? data : null;
  }

  router.post('/requester/enroll', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!deviceEnrollment) return res.status(404).json({ message: 'Device enrollment is unavailable.' });
    if (!serviceClient) return res.status(503).json({ message: 'Device enrollment is temporarily unavailable.' });
    const { mobile, code, device_session } = req.body ?? {};
    const phone = schoolPhone(mobile);
    if (!phone || typeof code !== 'string' || !/^[0-9a-f]{32}$/i.test(code) ||
      typeof device_session !== 'string' || !DEVICE_SESSION.test(device_session)) {
      throw invalid('Enter the enrollment code supplied by your administrator.');
    }
    const access = await requesterDevice('enroll', device_session, phone, code.toLowerCase());
    if (!access) return res.status(401).json({ message: 'The enrollment code is invalid, expired or already used.' });
    res.json({ requester_id: access.auth_user_id });
  });

  router.post('/requester/sign-in', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (deviceEnrollment) return res.status(403).json({ message: 'Use device enrollment to sign in.' });
    const phone = schoolPhone(req.body?.mobile);
    if (!phoneAuth || !serviceClient) {
      return res.status(503).json({ message: 'School sign-in is temporarily unavailable.' });
    }
    if (await requesterAuth('lookup', phone)) {
      const { error } = await phoneAuth().signInWithOtp({
        phone, options: { shouldCreateUser: false, channel: 'sms' },
      });
      if (error?.status === 429) return res.status(429).json({ message: 'Wait before requesting another code.' });
      if (error) return res.status(503).json({ message: 'Could not send a verification code. Try again.' });
    }
    return res.json({ verification_required: true });
  });

  router.post('/requester/verify', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (deviceEnrollment) return res.status(403).json({ message: 'Use device enrollment to sign in.' });
    const phone = schoolPhone(req.body?.mobile);
    const code = req.body?.code;
    if (!phoneAuth || !serviceClient) {
      return res.status(503).json({ message: 'School sign-in is temporarily unavailable.' });
    }
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw invalid('Enter the six-digit verification code.');
    const permitted = await requesterAuth('lookup', phone);
    if (permitted) {
      const { data, error } = await phoneAuth().verifyOtp({ phone, token: code, type: 'sms' });
      if (!error && data?.user?.id === permitted.auth_user_id && data.session) {
        const token = 'apg_' + randomBytes(32).toString('hex');
        const access = await requesterAuth('issue', phone, data.user.id, token);
        if (access) return res.json({
          token, requester_id: access.auth_user_id, school_code: access.school_code,
        });
      }
      if (error?.status === 429) return res.status(429).json({ message: 'Too many attempts. Try again later.' });
    }
    return res.status(401).json({ message: 'The code is invalid or expired.' });
  });

  router.use('/:surface', async (request, response, next) => {
    response.set('Cache-Control', 'private, no-store');
    if (!SURFACES.has(request.params.surface)) {
      return response.status(404).json({ message: 'Ticketing surface not found.' });
    }
    const bearer = /^Bearer ([^\s]+)$/i.exec(request.get('Authorization') || '');
    if (!bearer) return response.status(401).json({ message: 'Sign in to access AP Gurukulam.' });
    if (!anonClient || !serviceClient) {
      return response.status(503).json({ message: 'AP Gurukulam ticketing is unavailable.' });
    }
    if (request.params.surface === 'requester') {
      const token = bearer[1];
      const access = deviceEnrollment
        ? (DEVICE_SESSION.test(token) ? await requesterDevice('session', token) : null)
        : (/^apg_[0-9a-f]{64}$/.test(token) ? await requesterAuth('session', null, null, token) : null);
      if (!access) return response.status(401).json({ message: 'Sign in again to access AP Gurukulam.' });
      request.gurukulamActorId = access.auth_user_id;
      request.gurukulamRequesterSchool = access.school_code;
      if (deviceEnrollment) request.gurukulamDeviceSession = token;
      return next();
    }
    const { data, error } = await anonClient.auth.getUser(bearer[1]);
    if (error && (!error.status || error.status >= 500)) {
      return response.status(503).json({ message: 'Could not verify your session. Try again.' });
    }
    if (error || !data?.user || data.user.is_anonymous) {
      return response.status(401).json({ message: 'Sign in again to access AP Gurukulam.' });
    }
    request.gurukulamActorId = data.user.id;
    next();
  });

  async function invoke(request, operation, input = {}) {
    if (dutyTrackingEnabled && request.params.surface === 'fo' && ['list','get','close'].includes(operation)) {
      const result=await serviceClient.rpc('gurukulam_tracked_fo_ticket_api',{
        p_actor:request.gurukulamActorId,p_action:operation,p_input:{...input,pilot_school:pilotSchool??null,
          ...(adminDemo && pilotSchool && {admin_demo:true})},
      });
      return ticketData(result,operation);
    }
    const { data, error } = request.gurukulamDeviceSession
      ? await serviceClient.rpc('gurukulam_device_ticket_api', {
        pilot_school: pilotSchool, session_digest: hashToken(request.gurukulamDeviceSession), operation, input,
      })
      : await serviceClient.rpc('gurukulam_ticket_api', {
        actor_id: request.gurukulamActorId,
        surface: request.params.surface,
        operation,
        input: {
          ...input,
          pilot_school: pilotSchool ?? null,
          ...(adminDemo && pilotSchool && request.params.surface === 'fo' && { admin_demo: true }),
          ...(request.params.surface === 'requester' && { session_school: request.gurukulamRequesterSchool }),
        },
      });
    return ticketData({ data, error }, operation);
  }

  function ticketData({ data, error }, operation) {
    if (error) {
      if (/^PT(?:400|401|403|404|409)$/.test(error.code || '')) {
        throw Object.assign(new Error(error.message), { status: Number(error.code.slice(2)) });
      }
      console.error('AP Gurukulam database request failed', { operation, code: error.code });
      throw Object.assign(new Error('AP Gurukulam ticketing is temporarily unavailable.'), { status: 503 });
    }
    return data;
  }

  const dutyTrackingEnabled = process.env.ENABLE_GURUKULAM_FO_DUTY_TRACKING === 'true';
  async function invokeDutyTracking(req, res, surface, action, input = {}) {
    if (!dutyTrackingEnabled) return res.status(404).json({message: 'Gurukulam FO tracking is not enabled.'});
    const result = await serviceClient.rpc('gurukulam_fo_duty_tracking', {
      p_actor: req.gurukulamActorId, p_surface: surface, p_action: action, p_input: input,
    });
    return res.json(ticketData(result, 'fo-duty-tracking:' + action));
  }
  router.get('/head-office/fo-tracking/access', (req, res) => invokeDutyTracking(req, res, 'head-office', 'access'));
  router.get('/head-office/fo-tracking', (req, res) =>
    invokeDutyTracking(req, res, 'head-office', 'list', {date: req.query.date}));
  router.get('/head-office/fo-tracking/pending-sites', (req,res) => invokeDutyTracking(req,res,'head-office','pending-sites'));
  router.post('/head-office/fo-tracking/verify-site', (req, res) =>
    invokeDutyTracking(req, res, 'head-office', 'verify-site', {school_code: req.body?.school_code}));
  router.get('/fo/duty-tracking', (req, res) => invokeDutyTracking(req, res, 'fo', 'status'));
  router.get('/fo/duty-tracking/history', (req, res) => invokeDutyTracking(req, res, 'fo', 'history'));
  async function selfProfilePhoto(req,res,save) {
    res.set('Cache-Control','private, no-store');
    if (!dutyTrackingEnabled) return res.status(404).json({message:'Gurukulam FO tracking is not enabled.'});
    const p_photo=save ? await photoForStorage(req.body?.photo,true) : null;
    const result=await serviceClient.rpc('gurukulam_fo_profile_photo',{p_actor:req.gurukulamActorId,p_photo});
    return res.json(ticketData(result,'fo-profile-photo'));
  }
  router.get('/fo/profile-photo',(req,res)=>selfProfilePhoto(req,res,false));
  router.post('/fo/profile-photo',(req,res)=>selfProfilePhoto(req,res,true));
  for (const action of ['start-day','restart-day','location','register-site','check-in','check-out','end-day']) {
    router.post('/fo/duty-tracking/' + action, (req, res) => {
      const {latitude,longitude,accuracy_m,captured_at_ms,mocked,school_code,visit_id} = req.body ?? {};
      return invokeDutyTracking(req, res, 'fo', action, action === 'end-day' ? {} :
        {latitude,longitude,accuracy_m,captured_at_ms,mocked,school_code,visit_id});
    });
  }

  async function invokeVisitChecklist(request, operation, input = {}) {
    if (!visitChecklist) throw Object.assign(new Error('Gurukulam Checklist is not enabled.'), { status: 404 });
    if (dutyTrackingEnabled && (operation === 'form' || operation === 'submit')) {
      const result = await serviceClient.rpc('gurukulam_tracked_visit_checklist', {
        p_actor: request.gurukulamActorId, p_action: operation, p_input: input,
      });
      return ticketData(result, 'tracked-visit-checklist:' + operation);
    }
    const result = await serviceClient.rpc('gurukulam_visit_checklist_api', {
      actor_id: request.gurukulamActorId,
      surface: operation === 'list' ? 'head-office' : 'fo',
      operation,
      input,
    });
    return ticketData(result, 'visit-checklist:' + operation);
  }

  async function invokeDemoChecklist(req,res,action,input={}) {
    res.set('Cache-Control','private, no-store');
    if (!adminDemo || !pilotSchool) return res.status(404).json({message:'Maple Grove checklist demo is disabled.'});
    const result=await serviceClient.rpc('gurukulam_demo_checklist_submission',{
      p_actor:req.gurukulamActorId,p_action:action,p_input:input,
    });
    return res.json(ticketData(result,'demo-checklist:'+action));
  }
  router.get('/fo/demo-checklist/access',(req,res)=>invokeDemoChecklist(req,res,'access'));
  router.get('/fo/demo-checklist',(req,res)=>invokeDemoChecklist(req,res,'form'));
  router.post('/fo/demo-checklist/check-in',(req,res)=>invokeDemoChecklist(req,res,'check-in'));
  router.post('/fo/demo-checklist',(req,res)=>{
    const {request_id,visit_id,version,answers,school_code}=req.body??{};
    if (version!==1 || !answers || typeof answers!=='object' || Array.isArray(answers) || Object.keys(answers).length!==20
      || Object.entries(answers).some(([k,v])=>! /^[a-z][a-z0-9_]{0,39}$/.test(k) || !['yes','no','not_applicable'].includes(v))
      || (school_code!=null && school_code!=='MAPLE-GROVE-DEMO')) throw invalid('Complete all 20 Maple Grove demo checklist answers.');
    return invokeDemoChecklist(req,res,'submit',{request_id:uuid(request_id,'Invalid demo request ID.'),visit_id:uuid(visit_id,'Check in before submitting.'),version,answers,school_code:'MAPLE-GROVE-DEMO'});
  });

  router.get('/fo/visit-checklist', async (req, res) => {
    res.json(await invokeVisitChecklist(req, 'form'));
  });
  router.post('/fo/visit-checklist', async (req, res) => {
    const {
      school_code, request_id, version, answers, latitude, longitude, accuracy_m, mocked, captured_at_ms, visit_id,
    } = req.body ?? {};
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy_m)
      || !Number.isSafeInteger(captured_at_ms) || mocked !== false) {
      throw invalid('Capture a current device GPS reading before submitting.');
    }
    if (typeof school_code !== 'string' || school_code.length < 1 || school_code.length > 128
      || !Number.isSafeInteger(version) || version < 1 || version > 999999999
      || !answers || typeof answers !== 'object' || Array.isArray(answers)
      || Object.keys(answers).length > 50
      || Object.entries(answers).some(([key, value]) =>
        !/^[a-z][a-z0-9_]{0,39}$/.test(key) || !['yes', 'no', 'not_applicable'].includes(value))) {
      throw invalid('Choose your school and complete the checklist.');
    }
    res.json(await invokeVisitChecklist(req, 'submit', {
      school_code, request_id: uuid(request_id, 'Invalid checklist request ID.'), version, answers,
      latitude, longitude, accuracy_m, mocked, captured_at_ms,
      ...(dutyTrackingEnabled ? {visit_id: uuid(visit_id, 'Check in at a school before submitting.')} : {}),
    }));
  });
  router.get('/head-office/visit-checklist', async (req, res) => {
    const offset = req.query.offset ?? '0';
    if (typeof offset !== 'string' || !/^[0-9]{1,6}$/.test(offset)) throw invalid('Invalid checklist page.');
    const rows = await invokeVisitChecklist(req, 'list', { offset: Number(offset) });
    res.json({ submissions: rows.slice(0, 50), has_more: rows.length > 50 });
  });

  router.get('/head-office/visit-checklist-dashboard', async (req, res) => {
    if(req.query.mode==='demo-visits') return invokeDemoChecklist(req,res,'list');
    if (req.query.mode === 'demo') {
      const result = await serviceClient.rpc('gurukulam_checklist_demo_roster', {
        p_actor: req.gurukulamActorId,
      });
      return res.json(ticketData(result, 'visit-checklist-demo-roster'));
    }
    if (!visitChecklist || req.query.mode !== 'live') {
      return res.status(404).json({ message: 'The real checklist is not enabled.' });
    }
    const school = req.query.school_code ?? null;
    const month = req.query.month ?? null;
    const offset = req.query.offset ?? '0';
    if (typeof offset !== 'string' || !/^\d{1,6}$/.test(offset) ||
      (school !== null && (typeof school !== 'string' || !school || school.length > 128 ||
        typeof month !== 'string' || !/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month)))) {
      throw invalid('Choose a school and a valid checklist month.');
    }
    const result = await serviceClient.rpc('gurukulam_checklist_month_report', {
      p_actor: req.gurukulamActorId, p_school: school, p_month: school === null ? null : month,
      p_offset: Number(offset),
    });
    return res.json(ticketData(result, 'visit-checklist-month-report'));
  });

  router.get('/requester/session', (req, res) => {
    if (!deviceEnrollment) return res.status(404).json({ message: 'Device enrollment is unavailable.' });
    res.json({ requester_id: req.gurukulamActorId });
  });
  router.post('/requester/sign-out', async (req, res) => {
    if (!deviceEnrollment) return res.status(404).json({ message: 'Device enrollment is unavailable.' });
    await requesterDevice('sign-out', req.gurukulamDeviceSession);
    res.json({ signed_out: true });
  });

  mountGurukulamClientReview(router, '/requester', {
    serviceClient,
    authorize(req, res) {
      if (!req.gurukulamDeviceSession) {
        res.status(403).json({ message: 'Device enrollment is required for school review.' });
        return null;
      }
      return {
        p_mode: 'requester', p_device: hashToken(req.gurukulamDeviceSession),
        p_pilot: pilotSchool, p_expected_fo: null,
      };
    },
    onError(_res, error) { return ticketData({ error }, 'client review'); },
  });

  async function supplies(req, res, action, input = {}) {
    if (!req.gurukulamDeviceSession) {
      return res.status(403).json({ message: 'Device enrollment is required for monthly supplies.' });
    }
    const result = await serviceClient.rpc('gurukulam_requester_supplies', {
      pilot_school: pilotSchool, session_digest: hashToken(req.gurukulamDeviceSession),
      action, ...input,
    });
    res.json(ticketData(result, 'supplies'));
  }
  router.get('/requester/supplies', (req, res) => supplies(req, res, 'list'));
  router.post('/requester/supplies', (req, res) => {
    const { month, status } = req.body ?? {};
    if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])-01$/.test(month) ||
        !['received', 'not_received'].includes(status)) {
      throw invalid('Choose a supplies status for an available month.');
    }
    return supplies(req, res, 'submit', { supply_month: month, decision: status });
  });

  router.get('/:surface/access', async (req, res) => res.json(await invoke(req, 'access')));
  router.get('/:surface/schools', async (req, res) => res.json({ schools: await invoke(req, 'schools') }));
  router.get('/:surface/tickets', async (req, res) => {
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2147483597) throw invalid('Invalid page.');
    const tickets = await invoke(req, 'list', { offset, unassigned: req.query.queue === 'unassigned' });
    if (req.params.surface==='fo' && req.query.demo_only==='true') {
      if (!adminDemo || !pilotSchool) return res.status(404).json({message:'Maple Grove demo is disabled.'});
      const access=await serviceClient.rpc('gurukulam_demo_checklist_submission',{p_actor:req.gurukulamActorId,p_action:'access',p_input:{}});
      ticketData(access,'demo-ticket-access');
      return res.json({tickets:tickets.slice(0,50).filter(t=>t.school_code==='MAPLE-GROVE-DEMO'),has_more:tickets.length>50});
    }
    res.json({ tickets: tickets.slice(0, 50), has_more: tickets.length > 50 });
  });
  router.get('/:surface/receipts/:requestId', async (req, res) => {
    res.json({ ticket: await invoke(req, 'receipt', { request_id: uuid(req.params.requestId, 'Invalid submission ID.') }) });
  });
  router.post('/:surface/tickets', async (req, res) => {
    if (req.params.surface !== 'requester') return res.status(403).json({ message: 'School requester access is required.' });
    await invoke(req, 'access');
    const { request_id, area_id, issue, photo } = req.body ?? {};
    res.json({ ticket: await invoke(req, 'submit', {
      request_id: uuid(request_id, 'Invalid submission ID.'),
      area_id: uuid(area_id, 'Choose an area within your school.'),
      issue: requiredText(issue, 'an issue'),
      photo: await photoForStorage(photo, true),
    }) });
  });
  router.get('/:surface/tickets/:id', async (req, res) => {
    res.json({ ticket: await invoke(req, 'get', { id: uuid(req.params.id, 'Invalid ticket ID.') }) });
  });
  router.get('/:surface/tickets/:id/evidence/:kind', async (req, res) => {
    const { kind } = req.params;
    if (!['before', 'after'].includes(kind)) return res.status(404).json({ message: 'Evidence not found.' });
    const photo = await invoke(req, 'evidence', { id: uuid(req.params.id, 'Invalid ticket ID.'), kind });
    res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(Buffer.from(photo, 'base64'));
  });
  router.post('/:surface/tickets/:id/:action', async (req, res) => {
    const { surface, action } = req.params;
    if (!(surface === 'fo' && ['start', 'close'].includes(action))
      && !(surface === 'requester' && action === 'cancel')) {
      return res.status(403).json({ message: 'This ticket action is unavailable for your account.' });
    }
    const id = uuid(req.params.id, 'Invalid ticket ID.');
    const input = { id };
    if (action === 'close') {
      await invoke(req, 'get', { id });
      input.photo = await photoForStorage(req.body?.photo, true);
      if (dutyTrackingEnabled && req.body?.resolution != null) input.resolution = requiredText(req.body.resolution, 'a closure note');
    }
    res.json({ ticket: await invoke(req, action, input) });
  });
  router.post('/fo/push-devices/:action', async (req, res) => {
    const action = { register: 'register_device', remove: 'remove_device' }[req.params.action];
    const { token } = req.body ?? {};
    if (!action || typeof token !== 'string' || !/^\S{1,4096}$/.test(token)) {
      throw invalid('A valid notification device token is required.');
    }
    res.json(await invoke({ ...req, params: { surface: 'fo' } }, action, { token }));
  });
  router.use((error, _req, res, _next) => {
    const status = error.status === 413 ? 413 : error.status ?? 500;
    const message = status === 413 ? 'The photo is too large.' : status === 500
      ? 'Unable to complete the AP Gurukulam request.' : error.message;
    res.status(status).json({ message });
  });
  return router;
}

