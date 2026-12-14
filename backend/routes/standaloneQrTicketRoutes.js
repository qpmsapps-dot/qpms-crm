import express from 'express';
import sharp from 'sharp';
import {createHmac,createHash,randomBytes,randomInt,randomUUID,timingSafeEqual} from 'node:crypto';
import {generateQrPngDataUrl} from '../services/hospitalFeedbackQrService.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key=/^[a-f0-9]{64}$/;
const tokenize=(secret,tag,val)=>createHmac('sha256',secret).update(tag+':'+val).digest('hex');
const sha=x=>createHash('sha256').update(x).digest('hex');
function fail(status,message){throw Object.assign(new Error(message),{status});}
function requireConfig(env){
  if(!env.STANDALONE_QR_SECRET||env.STANDALONE_QR_SECRET.length<48)fail(503,'QR ticketing is not configured.');
  try{
    const origin=new URL(env.STANDALONE_PUBLIC_ORIGIN);
    if(origin.protocol==='https:'&&origin.href===origin.origin+'/')return {root:origin.origin,secret:env.STANDALONE_QR_SECRET};
  }catch{}
  fail(503,'QR ticketing is not configured.');
}
const wrap=fn=>async(req,res)=>{
  res.set('Cache-Control','no-store');
  res.set('X-Robots-Tag','noindex, nofollow');
  try{await fn(req,res);}catch(e){
    const expected=[400,403,404,409,413,429,502,503].includes(e.status);
    res.status(expected?e.status:503).json({message:expected?e.message:'Standalone ticketing is unavailable. Try again later.'});
  }
};
function guestMode(env,id){
 const pilot=env.STANDALONE_GUEST_PILOT_SITE_ID;
 if(!pilot)return false;
 if(!uuid.test(pilot)||pilot!==id)fail(404,'This site QR is not available.');
 return true;
}
async function siteFor(c,id,guest=false){
 if(!uuid.test(id))fail(404,'This site QR is not available.');
 const row=await c.from('standalone_ticket_sites').select('id,name,services,client_whatsapp_e164').eq('id',id).maybeSingle();
 if(row.error)throw Error();
 if(!row.data||(!guest&&!row.data.client_whatsapp_e164))fail(404,'This site QR is not available.');
 return row.data;
}
async function rpc(c,fn,params){
 const r=await c.rpc(fn,params);if(r.error)throw Error();return r.data;
}

export async function sendStandaloneOtp({env,phone,code,fetcher=fetch}){
 const {STANDALONE_WA_PHONE_ID:id,STANDALONE_WA_TOKEN:token,STANDALONE_WA_API_VERSION:version,
   STANDALONE_WA_OTP_TEMPLATE:name,STANDALONE_WA_OTP_LANGUAGE:language='en'}=env;
 if(!/^\d+$/.test(id||'')||!/^v\d{2}\.\d$/.test(version||'')||!/^[a-z0-9_]+$/.test(name||'')||!token)fail(503,'WhatsApp verification is not configured.');
 const parameter={type:'text',text:code};
 const result=await fetcher('https://graph.facebook.com/'+version+'/'+id+'/messages',{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
   body:JSON.stringify({messaging_product:'whatsapp',to:phone.slice(1),type:'template',template:{name,language:{code:language},components:[
     {type:'body',parameters:[parameter]},{type:'button',sub_type:'url',index:'0',parameters:[parameter]}
   ]}}),signal:AbortSignal.timeout(10_000)
 }).catch(()=>null);
 if(!result?.ok||!(await result.json().catch(()=>null))?.messages?.[0]?.id)fail(502,'WhatsApp could not confirm sending the code. Wait before trying again.');
}

export async function sanitizeTicketPhoto(data){
 if(typeof data!=='string'||data.length>7_000_000)fail(413,'Choose an image of 5 MB or less.');
 const m=data.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
 if(!m)fail(400,'Choose a JPEG, PNG or WebP photo.');
 const raw=Buffer.from(m[2],'base64');
 if(!raw.length||raw.length>5_000_000)fail(413,'Choose an image of 5 MB or less.');
 try{
  const image=sharp(raw,{limitInputPixels:25_000_000,failOn:'warning'});
  const meta=await image.metadata();
  if(meta.format!==m[1]||(meta.pages??1)>1)throw Error();
  const result=await image.rotate().resize({width:1440,height:1440,fit:'inside',withoutEnlargement:true}).jpeg({quality:78}).toBuffer();
  if(result.length>1_500_000)throw Error();
  return result;
 }catch{fail(400,'This photo could not be processed. Try another photo.');}
}

export function createStandaloneQrAdminRouter({getClient,isAdmin,env=process.env}){
 const r=express.Router();
 r.post('/:siteId/qr',wrap(async(req,res)=>{
   if(!isAdmin(req.profile))fail(403,'Site Master requires a platform admin.');
   const {root,secret}=requireConfig(env);
   const guest=guestMode(env,req.params.siteId),site=await siteFor(getClient(),req.params.siteId,guest);
   const token=site.id+'.'+tokenize(secret,'qr',site.id);
   const url=root+'/standalone/q/'+token+(guest?'/raise-ticket':'/verify');
   return res.json({url,qr_png_data_url:await generateQrPngDataUrl(url)});
 }));
 return r;
}

export function createStandaloneQrPublicRouter({getClient,env=process.env,send=sendStandaloneOtp}){
 const r=express.Router();
 function context(req){
   const {root,secret}=requireConfig(env);
   if(req.method==='POST'&&req.get('Origin')!==root)fail(403,'Open the original QR link to continue.');
   const [id,signature,extra]=req.params.token.split('.');
   if(!uuid.test(id)||!key.test(signature||'')||extra!==undefined||
    !timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(tokenize(secret,'qr',id),'hex')))fail(404,'This site QR is not available.');
   return {id,secret,guest:guestMode(env,id),c:getClient()};
 }
 r.get('/:token',wrap(async(req,res)=>{
   const {id,c,guest}=context(req),s=await siteFor(c,id,guest);
   return res.json({name:s.name,services:s.services,...(guest?{guest:true}:{whatsapp_last4:s.client_whatsapp_e164.slice(-4)})});
 }));
 r.post('/:token/request',wrap(async(req,res)=>{
   const {id,secret,c,guest}=context(req);
   if(guest)fail(404,'WhatsApp verification is not in use for this pilot.');
   const s=await siteFor(c,id);
   const challenge=randomUUID(),code=String(randomInt(0,1_000_000)).padStart(6,'0');
   const issued=await rpc(c,'standalone_issue_otp',{p_id:challenge,p_site:id,p_phone:s.client_whatsapp_e164,
     p_recipient:tokenize(secret,'phone',s.client_whatsapp_e164),p_code:tokenize(secret,'otp',challenge+':'+code)});
   if(!issued)fail(429,'Please wait before requesting another WhatsApp code.');
   await send({env,phone:s.client_whatsapp_e164,code});
   const change=await c.from('standalone_otp_challenges').update({delivery_accepted:true}).eq('id',challenge);
   if(change.error)throw Error();
   return res.status(201).json({challenge,resend_after_seconds:45,expires_in_seconds:300});
 }));
 r.post('/:token/verify',wrap(async(req,res)=>{
   const {id,secret,c,guest}=context(req);
   if(guest)fail(404,'WhatsApp verification is not in use for this pilot.');
   const s=await siteFor(c,id);
   const {challenge,code}=req.body||{};
   if(typeof challenge!=='string'||!uuid.test(challenge)||typeof code!=='string'||!/^\d{6}$/.test(code))fail(400,'Enter the six-digit code.');
   const session=randomBytes(32).toString('hex');
   if(!await rpc(c,'standalone_verify_otp',{p_site:id,p_id:challenge,p_recipient:tokenize(secret,'phone',s.client_whatsapp_e164),p_code:tokenize(secret,'otp',challenge+':'+code),p_session:sha(session)}))fail(400,'Code incorrect or expired. Try again or request a new code.');
   return res.json({verification:session,expires_in_seconds:900});
 }));
 // Limit costly image decoding per API instance. The database also caps
 // committed guest tickets across all instances, under a per-site lock.
 let windowStarted=0, attempts=0, decoding=0;
 r.post('/:token/guest-ticket',wrap(async(req,res)=>{
   const {id,c,guest}=context(req);
   if(!guest)fail(404,'Guest ticketing is not enabled.');
   const {request_id,service,issue,photo}=req.body||{};
   const description=typeof issue==='string'?issue.trim():'';
   if(typeof request_id!=='string'||!uuid.test(request_id)||!description||description.length>700)fail(400,'Enter a valid issue.');
   const now=Date.now();
   if(now-windowStarted>=60_000){windowStarted=now;attempts=0;}
   if(attempts>=25||decoding>=2)fail(429,'The pilot is busy. Please wait and retry.');
   attempts++;decoding++;
   try{
    const s=await siteFor(c,id,true);
    if(!s.services.includes(service))fail(400,'Select a valid service.');
    const jpeg=await sanitizeTicketPhoto(photo);
    const receipt=await rpc(c,'standalone_submit_guest_ticket',{p_site:id,p_request:request_id,
     p_digest:sha(JSON.stringify([service,description,sha(photo)])),p_service:service,p_issue:description,p_photo:jpeg.toString('base64')});
    if(receipt==='rate_limited')fail(429,'The pilot has reached its submission limit. Try again later.');
    if(receipt==='conflict')fail(409,'This request was already submitted with different details.');
    if(!receipt||receipt==='invalid')fail(400,'The site or service is no longer available.');
    return res.json({ticket:receipt,site:s.name,service,status:'Open'});
   }finally{decoding--;}
 }));
 r.post('/:token/ticket',wrap(async(req,res)=>{
   const {id,secret,c,guest}=context(req);
   if(guest)fail(404,'WhatsApp verification is not in use for this pilot.');
   const s=await siteFor(c,id);
   const {verification,service,issue,photo}=req.body||{};
   if(typeof verification!=='string'||!key.test(verification))fail(403,'Verify on WhatsApp before submitting.');
   const description=typeof issue==='string'?issue.trim():'';
   if(!s.services.includes(service)||!description||description.length>700)fail(400,'Select a valid service and enter an issue.');
   // Avoid decoding a file until a current, site-bound verification exists.
   const digest=sha(verification),match=await c.from('standalone_otp_challenges')
     .select('verified_until').eq('site_id',id).eq('session_digest',digest)
     .eq('recipient_key',tokenize(secret,'phone',s.client_whatsapp_e164)).maybeSingle();
   if(match.error)throw Error();
   if(!match.data||new Date(match.data.verified_until).getTime()<=Date.now())fail(403,'Your verification expired. Verify again.');
   const jpeg=await sanitizeTicketPhoto(photo);
   const receipt=await rpc(c,'standalone_submit_ticket',{p_site:id,p_recipient:tokenize(secret,'phone',s.client_whatsapp_e164),
    p_session:digest,p_digest:sha(JSON.stringify([service,description,sha(photo)])),p_service:service,p_issue:description,p_photo:jpeg.toString('base64')});
   if(!receipt)fail(409,'This verification has expired or was already used for a different ticket.');
   return res.json({ticket:receipt,site:s.name,service,status:'Open'});
 }));
 return r;
}
