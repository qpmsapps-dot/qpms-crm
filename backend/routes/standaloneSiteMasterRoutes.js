import express from 'express';

const columns='id,name,state,branch,services,fo_profile_id,ops_profile_id,created_at,client_contact_name,client_whatsapp_e164';
const peopleColumns='id,full_name,display_name,employee_code,role,auth_user_id';
const state='TN';
const roles=['FO','Operations Manager'];
const terms=['HK','Security','Technical'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const excluded=/\b(?:pvr|hdfc|jio|croma)\b/i;
const safeSite=({client_whatsapp_e164,...site})=>({...site,client_whatsapp_last4:client_whatsapp_e164?.slice(-4)||null});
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

export function createStandaloneSiteMasterRouter({getClient,isAdmin}){
  const router=express.Router();
  router.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    const p=req.profile;
    if(p?.is_active!==true||clean(p.status).toLowerCase()!=='active'||!isAdmin(p))return res.status(403).json({message:'Site Master requires a platform admin.'});
    next();
  });
  function roster(client){
    return client.from('profiles').select(peopleColumns).eq('business','Standalone').eq('state',state).eq('is_active',true).ilike('status','active').in('role',roles).not('auth_user_id','is',null);
  }
  router.get('/',async(_req,res)=>{
    try{
      const c=getClient();
      const [people,sites]=await Promise.all([roster(c).order('full_name'),c.from('standalone_ticket_sites').select(columns).order('created_at',{ascending:false}).limit(100)]);
      if(people.error||sites.error)throw Error();
      return res.json({sites:sites.data.map(safeSite),staff:people.data.map(({id,full_name,display_name,employee_code,role})=>({id,name:display_name||full_name||employee_code,role}))});
    }catch{return res.status(503).json({message:'Site Master storage is not available.'});}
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
