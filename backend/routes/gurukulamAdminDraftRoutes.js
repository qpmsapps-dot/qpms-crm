import { Router } from 'express';
import QRCode from 'qrcode';
import { principalInviteHandler } from './gurukulamPrincipalEmail.js';
import { photoForStorage } from './gurukulamTicketRoutes.js';
import { createHash, randomBytes } from 'node:crypto';

const invalid = (message) => Object.assign(new Error(message), { status: 400 });

export function parseGurukulamBulkCandidates(body = {}) {
  if (!Array.isArray(body.candidates) || body.candidates.length < 1 || body.candidates.length > 250) {
    throw invalid('Provide between 1 and 250 principal candidates.');
  }
  const str = (value, max) => typeof value === 'string' && value.length <= max ? value.trim() : null;
  return body.candidates.map(row => {
    const raw = str(row?.mobile, 24)?.replace(/[\s()-]/g, '') ?? '';
    const mobile = /^(?:\+91)?[6-9]\d{9}$/.test(raw)
      ? raw.startsWith('+91') ? raw : '+91' + raw : null;
    return {
      source_row: Number.isSafeInteger(row?.source_row) && row.source_row > 0 && row.source_row <= 100000
        ? row.source_row : null,
      district: str(row?.district, 160),
      school_name: str(row?.school_name, 160),
      full_name: str(row?.full_name, 160),
      mobile,
      expected_school_code: str(row?.expected_school_code, 80),
    };
  });
}

export function createGurukulamAdminDraftRouter({ getClient, isAdmin, principalPilotSchool, rosterActivationSchool, adminDemo, adminDemoDevice = false, adminDemoPasswordEmail, principalEmailSchool, principalEmailRedirect }) {
  const router = Router();
  router.use((req, res, next) => {
    if (!req.profile?.id || req.profile.is_active !== true || req.profile.web_access_enabled === false || !isAdmin(req.profile)) {
      return res.status(403).json({ message: 'Platform admin access is required.' });
    }
    next();
  });
  router.post('/principals/invite', principalInviteHandler({
    getClient, school: principalEmailSchool, redirectTo: principalEmailRedirect,
  }));
  const bulk = (commit) => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { data, error } = await getClient().rpc('gurukulam_bulk_principal_drafts', {
        p_actor: req.profile.id, p_commit: commit, p_rows: parseGurukulamBulkCandidates(req.body),
      });
      if (error) {
        if (error.code === '22023') return res.status(400).json({ message: 'Check the uploaded candidate rows.' });
        if (error.code === '42501') return res.status(403).json({ message: 'Platform admin access is required.' });
        return res.status(503).json({ message: 'Gurukulam bulk draft storage is not ready.' });
      }
      res.json(data);
    } catch (error) {
      res.status(error.status === 400 ? 400 : 503).json({
        message: error.status === 400 ? error.message : 'Gurukulam bulk draft storage is not ready.',
      });
    }
  };
  router.post('/principals/enroll-demo', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!principalPilotSchool) return res.status(404).json({ message: 'Gurukulam pilot enrollment is not enabled.' });
    const { auth_user_id: authId, verified_demo_control: confirmed } = req.body ?? {};
    if (confirmed !== true || typeof authId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(authId)) {
      return res.status(400).json({ message: 'Enter the verified demo account User UID and confirm you control it.' });
    }
    try {
      const code = randomBytes(16).toString('hex');
      const { error } = await getClient().rpc('gurukulam_enroll_demo_principal', {
        p_actor: req.profile.id, p_school: principalPilotSchool, p_principal: authId,
        p_code_hash: createHash('sha256').update(code).digest('hex'),
      });
      if (error?.code === 'PT403' || error?.code === '42501') {
        return res.status(403).json({ message: 'Use a verified, non-employee demo account for the active Duppalavalasa pilot.' });
      }
      if (error?.code === 'PT409') {
        return res.status(409).json({ message: 'Existing access or school configuration must be reviewed by an administrator.' });
      }
      if (error) return res.status(503).json({ message: 'Gurukulam pilot enrollment is not ready.' });
      return res.json({ enrollment_code: code, expires_in_minutes: 20 });
    } catch {
      return res.status(503).json({ message: 'Gurukulam pilot enrollment is not ready.' });
    }
  });
  router.post('/principals/activate', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!rosterActivationSchool) return res.status(404).json({ message: 'Principal activation is not enabled.' });
    if (req.body?.confirm_activation !== true || req.body?.school_code !== rosterActivationSchool) {
      return res.status(400).json({ message: 'Select the pilot school and confirm Principal activation.' });
    }
    try {
      const code = randomBytes(16).toString('hex');
      const { error } = await getClient().rpc('gurukulam_activate_roster_principal', {
        p_actor: req.profile.id, p_school: rosterActivationSchool,
        p_code_hash: createHash('sha256').update(code).digest('hex'),
      });
      if (error?.code === '42501') return res.status(403).json({ message: 'Platform admin access is required.' });
      if (error?.code === 'PT412') return res.status(422).json({ message: 'The saved Principal’s mobile number needs a verified, non-staff sign-in account before activation.' });
      if (error?.code === 'PT409') return res.status(409).json({ message: 'Check the saved Principal, school routing or existing device access. No existing access was replaced.' });
      if (error) return res.status(503).json({ message: 'Principal activation is not ready.' });
      return res.json({ enrollment_code: code, expires_in_minutes: 20 });
    } catch {
      return res.status(503).json({ message: 'Principal activation is not ready.' });
    }
  });
  router.post('/demo-device/password-access',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    if (!adminDemo || !adminDemoDevice || !adminDemoPasswordEmail) return res.status(404).json({message:'Maple Grove password testing is not enabled.'});
    if (!req.authUser?.id || req.authUser.is_anonymous) return res.status(403).json({message:'Platform admin sign-in is required.'});
    const {action,confirmed}=req.body??{};
    if (!['enable','disable'].includes(action)||confirmed!==true)
      return res.status(400).json({message:'Confirm the Maple Grove test login action.'});
    try {
      const {data,error}=await getClient().rpc('gurukulam_bind_maple_grove_password',{
        p_actor:req.profile.id,p_actor_auth:req.authUser.id,p_email:adminDemoPasswordEmail,p_action:action,
      });
      if(error?.code==='42501') return res.status(403).json({message:'Platform admin access is required.'});
      if(['PT404','PT409'].includes(error?.code)) return res.status(Number(error.code.slice(2))).json({message:error.message});
      if(error||!data) return res.status(503).json({message:'Maple Grove test access was not confirmed.'});
      return res.json(data);
    } catch { return res.status(503).json({message:'Maple Grove test access was not confirmed.'}); }
  });
  const manageDemoDevice=(action)=>async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    if (!adminDemo || !adminDemoDevice) return res.status(404).json({message:'Maple Grove QR setup is not enabled.'});
    if (!req.authUser?.id || req.authUser.is_anonymous) return res.status(403).json({message:'Platform admin sign-in is required.'});
    const {confirmed,label,device_id:deviceId}=req.body ?? {};
    if (action!=='list' && confirmed!==true) return res.status(400).json({message:'Confirm the demo device action.'});
    if (action==='issue' && (typeof label!=='string' || !label.trim() || label.trim().length>60)) {
      return res.status(400).json({message:'Give this demo phone a name of up to 60 characters.'});
    }
    if (action==='revoke' && (typeof deviceId!=='string' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(deviceId))) {
      return res.status(400).json({message:'Choose the demo phone to revoke.'});
    }
    try {
      const code=action==='issue'?'apg_demo_'+randomBytes(32).toString('hex'):null;
      const qr=code?await QRCode.toDataURL(code,{width:280,margin:3,errorCorrectionLevel:'M'}):null;
      const {data,error}=await getClient().rpc('gurukulam_manage_maple_grove_demo_slots',{
        p_actor:req.profile.id,p_auth:req.authUser.id,p_action:action,
        ...(action==='issue' && {p_label:label.trim(),p_code_hash:createHash('sha256').update(code).digest('hex')}),
        ...(action==='revoke' && {p_device_id:deviceId}),
      });
      if (error?.code==='42501') return res.status(403).json({message:'Platform admin access is required.'});
      if (error?.code==='PT404') return res.status(404).json({message:'Demo phone not found.'});
      if (error?.code==='PT409') return res.status(409).json({message:error.message});
      if (error || !data) return res.status(503).json({message:'Demo device action not confirmed.'});
      if (action==='list') return res.json({devices:data});
      if (action==='revoke') return res.json({revoked:true});
      return res.json({id:data.id,label:label.trim(),code,qr,expires_in_minutes:20});
    } catch {
      return res.status(503).json({message:'Demo device action not confirmed.'});
    }
  };
  router.post('/demo-device/list',manageDemoDevice('list'));
  router.post('/demo-device/issue',manageDemoDevice('issue'));
  router.post('/demo-device/revoke',manageDemoDevice('revoke'));

  router.post('/demo-ticket', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!adminDemo) return res.status(404).json({ message: 'Admin demo is not enabled.' });
    if (!req.authUser?.id || req.authUser.is_anonymous) return res.status(403).json({ message: 'Platform admin sign-in is required.' });
    const { request_id, photo } = req.body ?? {};
    if (Object.keys(req.body ?? {}).some((key) => !['request_id', 'photo'].includes(key)) ||
        typeof request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request_id)) {
      return res.status(400).json({ message: 'Supply a demo photo and a valid request ID only.' });
    }
    try {
      const evidence = await photoForStorage(photo, true);
      const { data, error } = await getClient().rpc('gurukulam_submit_admin_demo_ticket', {
        p_actor: req.profile.id, p_auth: req.authUser.id, p_pilot: adminDemo.pilot,
        p_expected_fo: adminDemo.fo, p_request: request_id, p_photo: evidence,
      });
      if (error?.code === '42501') return res.status(403).json({ message: 'Platform admin access is required.' });
      if (error?.code === 'PT409') return res.status(409).json({ message: error.message });
      if (error || !data?.reference) return res.status(503).json({ message: 'The demo ticket was not confirmed. Retry with the same photo.' });
      return res.json({ reference: data.reference });
    } catch (error) {
      return res.status(error.status === 400 ? 400 : 503).json({
        message: error.status === 400 ? error.message : 'The demo ticket was not confirmed. Retry with the same photo.',
      });
    }
  });
  router.post('/schools', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { data, error } = await getClient().rpc('gurukulam_principal_draft_schools', { p_actor: req.profile.id });
      if (error?.code === '42501') return res.status(403).json({ message: 'Platform admin access is required.' });
      if (error || !Array.isArray(data)) return res.status(503).json({ message: 'School options are not available.' });
      return res.json({
        schools: data.filter((school) => school.code !== 'MAPLE-GROVE-DEMO'),
        activation_school_code: rosterActivationSchool ?? null,
        ...(principalEmailSchool && principalEmailRedirect && {
          principal_email_invite_enabled: true, principal_email_invite_school_code: principalEmailSchool,
        }),
        ...(adminDemo && { admin_demo_enabled: true }),
        ...(adminDemo && adminDemoDevice && { admin_demo_device_enabled: true }),
        ...(adminDemo && adminDemoDevice && adminDemoPasswordEmail && { admin_demo_password_enabled: true }),
      });
    } catch {
      return res.status(503).json({ message: 'School options are not available.' });
    }
  });
  router.post('/principals/preview', bulk(false));
  router.post('/principals/commit', bulk(true));
  return router;
}
