import { Router } from 'express';
import { createHash } from 'node:crypto';
import { photoForStorage } from './gurukulamTicketRoutes.js';

const CODE = /^apg_demo_[a-f0-9]{64}$/;
const DEVICE = /^apgmd_[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = (value) => createHash('sha256').update(value).digest('hex');

export function createGurukulamDemoDeviceRouter({ serviceClient, config }) {
  const router = Router();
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
  router.post('/enroll', (req,res) => {
    const {code,device_token} = req.body ?? {};
    if (typeof code !== 'string' || !CODE.test(code)) return res.status(401).json({message:'Get a new demo QR from CRM.'});
    return call(res,'enroll',device_token,{p_code_hash:digest(code)});
  });
  router.get('/session',(req,res)=>call(res,'session',bearer(req)));
  router.post('/sign-out',(req,res)=>call(res,'sign-out',bearer(req)));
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
