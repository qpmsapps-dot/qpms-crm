import express from 'express';

const columns='id,name,state,branch,services,fo_profile_id,ops_profile_id,created_at,created_by,client_contact_name,client_whatsapp_e164';
const peopleColumns='id,full_name,display_name,employee_code,role,auth_user_id';
const state='TN';
const roles=['FO','Operations Manager'];
const terms=['HK','Security','Technical'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const excluded=/\b(?:pvr|hdfc|jio|croma)\b/i;
const safeSite=({client_whatsapp_e164,...site})=>{
  delete site.created_by;
  return {...site,client_whatsapp_last4:client_whatsapp_e164?.slice(-4)||null};
};
const clean=x=>typeof x==='string'?x.trim().replace(/\s+/g,' '):'';
const safeName=(s,max)=>s.length>0&&s.length<=max&&!/[\u0000-\u001f\u007f]/.test(s);

export function parseStandaloneSite(p={}){
  if(!p||typeof p!=='object'||Array.isArray(p))return null;
  const name=clean(p.name),branch=clean(p.branch),client_contact_name=clean(p.client_contact_name);
  const given=clean(p.client_whatsapp_e164).replace(/[\s-]/g,'');
  const client_whatsapp_e164=given?(given.startsWith('+91')?given:'+91'+given):null;
  if((client_contact_name||given)&&(!safeName(client_contact_name,100)||!/^\+91[6-9][0-9]{9}$/.test(client_whatsapp_e164)))return null;
  if(!safeName(name,100)||!safeName(branch,80)||excluded.test(name)||p.state!==state)return null;
  if(!uuid.test(p.fo_profile_id||'')||!uuid.test(p.ops_profile_id||'')||p.fo_profile_id===p.ops_profile_id)return null;
  if(!Array.isArray(p.services)||!p.services.length||p.services.length>12)return null;
  const services=new Map();
  for(const raw of p.services){
    const s=clean(raw), key=s.toLowerCase();
    if(!safeName(s,40))return null;
    services.set(key,terms.find(t=>t.toLowerCase()===key)||s);
  }
  return {name,state,branch,client_contact_name:client_contact_name||null,client_whatsapp_e164,services:[...services.values()],fo_profile_id:p.fo_profile_id,ops_profile_id:p.ops_profile_id};
}

const ticketColumns='id,reference,service,issue,status,created_at,closed_at,resolution';
const ticketStatuses=['Open','In Progress','Closed'];
export function createStandaloneSiteMasterRouter({getClient,isAdmin,env=process.env}){
  const isPilotOwner=(s,p)=>env.STANDALONE_QR_TICKETS_ENABLED==='true' &&
    env.STANDALONE_TICKET_OPERATIONS_ENABLED==='true' && uuid.test(env.STANDALONE_GUEST_PILOT_SITE_ID||'') &&
    uuid.test(p?.id||'') && p?.is_demo!==true && p?.is_demo_read_only!==true &&
    p?.isDemoReadOnly!==true && p?.read_only!==true && p?.web_access_enabled===true &&
    s?.id===env.STANDALONE_GUEST_PILOT_SITE_ID && s.created_by===p.id &&
    s.name==='QPMS' && s.state==='TN' && s.branch==='Chennai';
  const router=express.Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    const p=req.profile;
    if(p?.is_active!==true||clean(p.status).toLowerCase()!=='active'||!isAdmin(p))return res.status(403).json({message:'Site Master requires a platform admin.'});
    next();
  });
  const configuredPilot=()=>env.STANDALONE_QR_TICKETS_ENABLED==='true' &&
    env.STANDALONE_TICKET_OPERATIONS_ENABLED==='true' && uuid.test(env.STANDALONE_GUEST_PILOT_SITE_ID||'');
  async function pilotSiteFor(client,profile){
    if(!configuredPilot()||!uuid.test(profile?.id||''))return null;
    const {data,error}=await client.from('standalone_ticket_sites').select('id,name,state,branch,created_by')
      .eq('id',env.STANDALONE_GUEST_PILOT_SITE_ID).eq('created_by',profile.id).maybeSingle();
    if(error)throw Error();
    return isPilotOwner(data,profile)?data:null;
  }
  function roster(client){
    return client.from('profiles').select(peopleColumns).eq('business','Standalone').eq('state',state).eq('is_active',true).ilike('status','active').in('role',roles).not('auth_user_id','is',null);
  }
  router.get('/',async(req,res)=>{
    try{
      const c=getClient();
      const [people,sites]=await Promise.all([roster(c).order('full_name'),c.from('standalone_ticket_sites').select(columns).order('created_at',{ascending:false}).limit(100)]);
      if(people.error||sites.error)throw Error();
      return res.json({sites:sites.data.map(s=>({...safeSite(s),can_review_pilot:isPilotOwner(s,req.profile)})),staff:people.data.map(({id,full_name,display_name,employee_code,role})=>({id,name:display_name||full_name||employee_code,role}))});
    }catch{return res.status(503).json({message:'Site Master storage is not available.'});}
  });
  // Read-only view for the creator of the existing QPMS guest pilot.
  // List entries never include contact data or image bytes.
  router.get('/pilot-tickets',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    const denied=()=>res.status(403).json({message:'This view is available only to the QPMS test site administrator.'});
    if(!configuredPilot())return denied();
    const {status,before_at,before_id}=req.query;
    const hasCursor=before_at!==undefined||before_id!==undefined;
    if(Object.keys(req.query).some(k=>!['status','before_at','before_id'].includes(k))||
       (status!==undefined&&!ticketStatuses.includes(status))||
       (hasCursor&&(typeof before_at!=='string'||typeof before_id!=='string'||
       !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(before_at)||!Number.isFinite(Date.parse(before_at))||!uuid.test(before_id))))
      return res.status(400).json({message:'Choose a valid status and page cursor.'});
    try{
      const c=getClient();
      const site=await pilotSiteFor(c,req.profile);
      if(!site)return denied();
      let list=c.from('standalone_qr_tickets').select(ticketColumns).eq('site_id',site.id);
      if(status)list=list.eq('status',status);
      if(hasCursor)list=list.or(`created_at.lt.${before_at},and(created_at.eq.${before_at},id.lt.${before_id})`);
      const {data,error:ticketError}=await list.order('created_at',{ascending:false}).order('id',{ascending:false}).limit(26);
      if(ticketError||!Array.isArray(data))throw Error();
      const tickets=data.slice(0,25).map(({id,reference,service,issue,status,created_at,closed_at,resolution})=>({
        id,reference,service,issue,status,created_at,closed_at,resolution,site_name:site.name,branch:site.branch,has_after_photo:status==='Closed',can_update:false,
      }));
      const last=tickets.at(-1);
      return res.json({tickets,next:data.length>25?{before_at:last.created_at,before_id:last.id}:null});
    }catch{return res.status(503).json({message:'QPMS test tickets are unavailable. Try again.'});}
  });
  router.get('/pilot-tickets/:id/photo/:kind',async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    res.set('X-Content-Type-Options','nosniff');
    const missing=()=>res.status(404).json({message:'Photo not found.'});
    if(!configuredPilot())return res.status(403).json({message:'This view is available only to the QPMS test site administrator.'});
    const {id,kind}=req.params;
    if(!uuid.test(id)||!['before','after'].includes(kind))return missing();
    try{
      const c=getClient(),site=await pilotSiteFor(c,req.profile);
      if(!site)return res.status(403).json({message:'This view is available only to the QPMS test site administrator.'});
      const column=kind==='before'?'photo_jpeg':'after_photo_jpeg';
      let query=c.from('standalone_qr_tickets').select(column).eq('site_id',site.id).eq('id',id);
      if(kind==='after')query=query.eq('status','Closed');
      const {data,error}=await query.maybeSingle();
      if(error)throw Error();
      const hex=data?.[column];
      if(typeof hex!=='string'||hex.length>3000002||!/^\\x(?:[a-f0-9]{2})+$/i.test(hex))return missing();
      const image=Buffer.from(hex.slice(2),'hex');
      if(image.length<4||image[0]!==0xff||image[1]!==0xd8||image[2]!==0xff)return missing();
      return res.type('image/jpeg').send(image);
    }catch{return res.status(503).json({message:'Photo is temporarily unavailable. Try again.'});}
  });
  router.post('/',async(req,res)=>{
    const value=parseStandaloneSite(req.body);
    if(!value)return res.status(400).json({message:'Enter a valid Tamil Nadu Standalone site, at least one service, an FO and an Operations Manager.'});
    try{
      const c=getClient();
      const people=await roster(c).in('id',[value.fo_profile_id,value.ops_profile_id]);
      if(people.error)throw Error();
      if(!people.data.some(p=>p.id===value.fo_profile_id&&p.role===roles[0])||!people.data.some(p=>p.id===value.ops_profile_id&&p.role===roles[1]))return res.status(400).json({message:'Select an active Tamil Nadu Standalone FO and Operations Manager.'});
      const saved=await c.from('standalone_ticket_sites').insert({...value,created_by:req.profile.id}).select(columns).single();
      if(saved.error?.code==='23505')return res.status(409).json({message:'A site with this name already exists in that branch.'});
      if(saved.error)throw Error();
      return res.status(201).json({site:safeSite(saved.data)});
    }catch{return res.status(503).json({message:'The site could not be saved. Try again.'});}
  });
  return router;
}
