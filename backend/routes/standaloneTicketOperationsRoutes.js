import express from 'express';
import {createHash} from 'node:crypto';
import {sanitizeTicketPhoto} from './standaloneQrTicketRoutes.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const statuses=['Open','In Progress','Closed'];
const fail=(status,message)=>Object.assign(new Error(message),{status});
function wrap(handler){
 return async (req,res)=>{
  res.set('Cache-Control','private, no-store');
  res.set('X-Content-Type-Options','nosniff');
  try{await handler(req,res);}catch(e){
   const expected=[400,403,404,409,413].includes(e.status);
   res.status(expected?e.status:503).json({message:expected?e.message:'Standalone tickets are unavailable. Try again.'});
  }
 };
}
export function createStandaloneTicketOperationsRouter({getClient,mobile=false}){
 const r=express.Router();
 r.use((req,res,next)=>{
  const p=req.profile;
  if(!uuid.test(p?.id||'')||p.is_active!==true||String(p.status).trim().toLowerCase()!=='active'||(!mobile&&p.state!=='TN')||
    p.business!=='Standalone'||!['FO','Operations Manager'].includes(p.role)){
    res.set('Cache-Control','private, no-store');
    return res.status(403).json({message:'Standalone ticket access requires an assigned pilot account.'});
  }
  next();
 });
 async function call(fn,data){const x=await getClient().rpc(fn,data);if(x.error)throw Error();return x.data;}
 function ticket(req){if(!uuid.test(req.params.id))throw fail(404,'Ticket not found.');return req.params.id;}
 r.get('/',wrap(async(req,res)=>{
  const {status,before_at,before_id}=req.query;
  if((status!==undefined&&!statuses.includes(status))||
    ((before_at!==undefined||before_id!==undefined)&&(!/^[0-9T:.+Z-]{20,40}$/.test(before_at||'')||
      !Number.isFinite(Date.parse(before_at))||!uuid.test(before_id||''))))throw fail(400,'Choose a valid status and page cursor.');
  const list=await call('standalone_list_assigned_tickets',{p_actor:req.profile.id,p_status:status??null,p_limit:26,
    p_before_at:before_at??null,p_before_id:before_id??null});
  const records=list.slice(0,25),last=records.at(-1);
  return res.json({tickets:records,next:list.length>25?{before_at:last.created_at,before_id:last.id}:null});
 }));
 r.get('/:id/photo/:kind',wrap(async(req,res)=>{
  const id=ticket(req),kind=req.params.kind;
  if(!['before','after'].includes(kind))throw fail(404,'Photo not found.');
  const result=await call('standalone_assigned_ticket_photo',{p_actor:req.profile.id,p_ticket:id,p_after:kind==='after'});
  if(!result)throw fail(404,'Photo not found.');
  return res.type('image/jpeg').send(Buffer.from(result,'base64'));
 }));
 r.post('/:id/:action',wrap(async(req,res)=>{
  const id=ticket(req),action=req.params.action;
  if(!['accept','close'].includes(action))throw fail(404,'Action not found.');
  if(req.profile.role!=='FO')throw fail(403,'Only the assigned Field Officer can update this ticket.');
  const data={p_actor:req.profile.id,p_ticket:id,p_action:action,p_resolution:null,p_photo:null,p_digest:null};
  if(action==='close'){
   const resolution=typeof req.body?.resolution==='string'?req.body.resolution.trim():'';
   if(!resolution||resolution.length>500)throw fail(400,'Enter a resolution note of up to 500 characters.');
   // Do not decode photo bytes before confirming this officer can access this ticket.
   const current=await call('standalone_assigned_ticket_state',{p_actor:req.profile.id,p_ticket:id});
   if(!current)throw fail(404,'Ticket not found.');
   if(current==='Open')throw fail(409,'Accept the ticket before closing it.');
   const jpeg=await sanitizeTicketPhoto(req.body?.photo);
   Object.assign(data,{p_resolution:resolution,p_photo:jpeg.toString('base64'),p_digest:createHash('sha256')
     .update(JSON.stringify([resolution,createHash('sha256').update(req.body.photo).digest('hex')])).digest('hex')});
  }
  const result=await call('standalone_transition_ticket',data);
  if(!result)throw fail(404,'Ticket not found.');
  if(result==='conflict')throw fail(409,'Ticket status has changed. Refresh and try again.');
  if(result==='invalid')throw fail(400,'Enter a resolution and a valid After photo.');
  // WhatsApp delivery will be integrated separately, never reported as sent here.
  return res.json({id,status:result});
 }));
 return r;
}
