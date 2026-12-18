import { Router } from 'express';
import { createHash } from 'node:crypto';
import { photoForStorage } from './gurukulamTicketRoutes.js';
import { mountGurukulamClientReview } from './gurukulamClientReview.js';

const CODE = /^apg_demo_[a-f0-9]{64}$/;
const PASSWORD_DEVICE = /^apgmp_[a-f0-9]{64}$/;
const DEMO_ID = '0000000001';
const DEVICE = /^apgmd_[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = (value) => createHash('sha256').update(value).digest('hex');

export function createGurukulamDemoDeviceRouter({ serviceClient, config, passwordAuth }) {
  const router = Router();
  let loginWindow = 0;
  let loginCount = 0;
  router.use((_req,res,next) => {
    res.set('Cache-Control','private, no-store');
    if (!config) return res.status(404).json({message:'Maple Grove device demo is not enabled.'});
    if (!serviceClient) return res.status(503).json({message:'Maple Grove device demo is temporarily unavailable.'});
    next();
  });

  async function call(res, action, token, fields = {}) {
    if (typeof token !== 'string' || !DEVICE.test(token)) return res.status(401).json({message:'Get a new demo QR from CRM.'});
    const result = await serviceClient.rpc('gurukulam_maple_grove_demo_device', {
      p_action: action, p_device_hash: digest(token), ...fields,
    });
    if (result.error?.code === 'PT401' || result.error?.code === '42501') {
      return res.status(401).json({message:'Get a new demo QR from CRM.'});
    }
    if (result.error?.code === 'PT409') return res.status(409).json({message:result.error.message});
    if (result.error || !result.data) return res.status(503).json({message:'Maple Grove device demo is temporarily unavailable.'});
    return res.json(result.data);
  }
  const bearer = (req) => /^Bearer (apgmd_[a-f0-9]{64})$/i.exec(req.get('Authorization') || '')?.[1];
  const pwBearer = (req) => /^Bearer (apgmp_[a-f0-9]{64})$/i.exec(req.get('Authorization') || '')?.[1];
  const passwordEnabled = () => Boolean(config?.passwordEmail && passwordAuth);
  const safeError = (res, error) => {
    if (/^PT(?:400|401|403|404|409)$/.test(error?.code ?? '')) {
      return res.status(Number(error.code.slice(2))).json({message:error.message});
    }
    return res.status(503).json({message:'Maple Grove sign-in or ticketing is temporarily unavailable.'});
  };
  mountGurukulamClientReview(router, '/principal', {
    serviceClient,
    authorize(req, res) {
      if (!passwordEnabled()) {
        res.status(404).json({ message: 'Maple Grove password sign-in is not enabled.' });
        return null;
      }
      const token = pwBearer(req);
      if (!token || !PASSWORD_DEVICE.test(token)) {
        res.status(401).json({ message: 'Sign in again.' });
        return null;
      }
      return { p_mode: 'demo', p_device: digest(token), p_pilot: config.pilot, p_expected_fo: config.fo };
    },
    onError: safeError,
  });
  const principalCall = async (req,res,action,fields={},photo=false) => {
    if (!passwordEnabled()) return res.status(404).json({message:'Maple Grove password sign-in is not enabled.'});
    const token = pwBearer(req);
    if (!token || !PASSWORD_DEVICE.test(token)) return res.status(401).json({message:'Sign in again.'});
    const result = await serviceClient.rpc('gurukulam_maple_grove_principal_ui',{
      p_device:digest(token), p_action:action, p_pilot:config.pilot, p_expected_fo:config.fo, p_input:fields,
    });
    if (result.error || !result.data) return safeError(res,result.error);
    if (photo) return res.set('X-Content-Type-Options','nosniff').type('image/jpeg').send(Buffer.from(result.data,'base64'));
    return res.json(result.data);
  };
  const uuid = (value) => {
    if (!UUID.test(value ?? '')) throw Object.assign(new Error('A valid demo ticket reference is required.'),{status:400});
    return value;
  };
  router.post('/password-sign-in', async (req,res) => {
    if (!passwordEnabled()) return res.status(404).json({message:'Maple Grove password sign-in is not enabled.'});
    const {login_id:loginId,password,device_token:device} = req.body ?? {};
    const denied = () => res.status(401).json({message:'Check the demo ID and password.'});
    if (loginId!==DEMO_ID || typeof password!=='string' || !password || password.length>128 ||
        typeof device!=='string' || !PASSWORD_DEVICE.test(device)) return denied();

    // One demo alias only. Bound attempts, in addition to the Auth provider's limits.
    const now=Date.now();
    if (now-loginWindow>=60_000) {loginWindow=now;loginCount=0;}
    if (++loginCount>12) return res.set('Retry-After',String(Math.max(1,Math.ceil((loginWindow+60_000-now)/1000))))
      .status(429).json({message:'Too many attempts. Wait a minute and try again.'});
    const result = await passwordAuth().signInWithPassword({email:config.passwordEmail,password});
    if (result.error?.status===429) return res.status(429).json({message:'Too many attempts. Try again later.'});
    if (result.error && (result.error.status??500)>=500) return safeError(res,null);
    // The provider confirms ownership. Never return provider session tokens to this app flow.
    const user=result.data?.user;
    if (result.error || !result.data?.session || !user?.id || !user.email_confirmed_at
      || user.email?.toLowerCase()!==config.passwordEmail) return denied();
    const open=await serviceClient.rpc('gurukulam_open_maple_grove_password_session',{
      p_tester:user.id,p_device:digest(device),p_pilot:config.pilot,p_expected_fo:config.fo,
    });
    if(open.error || !open.data) return safeError(res,open.error);
    return res.json(open.data);
  });
  router.get('/principal/schools',(req,res)=>principalCall(req,res,'schools'));
  router.get('/principal/tickets',(req,res)=>{
    const offset=Number(req.query.offset??0);
    if (!Number.isInteger(offset) || offset<0 || offset>10000) {
      return res.status(400).json({message:'Invalid page.'});
    }
    return principalCall(req,res,'list',{offset});
  });
  router.get('/principal/receipts/:id',(req,res)=>principalCall(req,res,'receipt',{request_id:uuid(req.params.id)}));
  router.get('/principal/tickets/:id',(req,res)=>principalCall(req,res,'get',{id:uuid(req.params.id)}));
  router.get('/principal/tickets/:id/evidence/:kind',(req,res)=>{
    if (!['before','after'].includes(req.params.kind)) return res.status(404).end();
    return principalCall(req,res,'evidence',{id:uuid(req.params.id),kind:req.params.kind},true);
  });
  router.post('/principal/tickets/:id/cancel',(req,res)=>principalCall(req,res,'cancel',{id:uuid(req.params.id)}));
  router.post('/principal/tickets',async(req,res)=>{
    if (!passwordEnabled()) return res.status(404).end();
    const token=pwBearer(req);
    if (!token || !PASSWORD_DEVICE.test(token)) return res.status(401).json({message:'Sign in again.'});
    const {request_id,area_id,issue,photo} = req.body ?? {};
    if (typeof issue!=='string' || !issue.trim() || issue.trim().length>1993) {
      return res.status(400).json({message:'Enter an issue of up to 1,993 characters.'});
    }
    const requestId=uuid(request_id), areaId=uuid(area_id);
    const session=await serviceClient.rpc('gurukulam_maple_grove_principal_ui',{
      p_device:digest(token),p_action:'session',p_pilot:config.pilot,p_expected_fo:config.fo,
    });
    if (session.error || !session.data) return safeError(res,session.error);
    return principalCall(req,res,'submit',{request_id:requestId,area_id:areaId,
      issue:issue.trim(),photo:await photoForStorage(photo,true)});
  });
  router.post('/enroll', (req,res) => {
    const {code,device_token} = req.body ?? {};
    if (typeof code !== 'string' || !CODE.test(code)) return res.status(401).json({message:'Get a new demo QR from CRM.'});
    return call(res,'enroll',device_token,{p_code_hash:digest(code)});
  });
  router.get('/session',(req,res)=>pwBearer(req)?principalCall(req,res,'session'):call(res,'session',bearer(req)));
  router.post('/sign-out',(req,res)=>pwBearer(req)?principalCall(req,res,'sign-out'):call(res,'sign-out',bearer(req)));
  router.post('/tickets',async(req,res)=>{
    const token = bearer(req);
    if (!token || !DEVICE.test(token)) return res.status(401).json({message:'Get a new demo QR from CRM.'});
    const {request_id,photo} = req.body ?? {};
    if (Object.keys(req.body ?? {}).some(key=>!['request_id','photo'].includes(key)) ||
        typeof request_id !== 'string' || !UUID.test(request_id)) {
      return res.status(400).json({message:'Supply a demo image and a valid submission ID only.'});
    }
    const session = await serviceClient.rpc('gurukulam_maple_grove_demo_device', {
      p_action:'session',p_device_hash:digest(token),
    });
    if (session.error?.code === 'PT401') return res.status(401).json({message:'Get a new demo QR from CRM.'});
    if (session.error || !session.data) return res.status(503).json({message:'Maple Grove device demo is temporarily unavailable.'});
    return call(res,'submit',token,{
      p_pilot:config.pilot,p_expected_fo:config.fo,p_request:request_id,
      p_photo:await photoForStorage(photo,true),
    });
  });
  router.use((error,_req,res,_next)=>{
    const status=error.status===400?400:503;
    return res.status(status).json({message:status===400?error.message:'Maple Grove device demo is temporarily unavailable.'});
  });
  return router;
}

