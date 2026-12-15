import {useEffect,useState} from 'react';
import {authenticatedApiRequest} from '../services/api.js';
import {canAccessNavRoute} from '../utils/authRoles.js';
import {isDemoUser} from '../utils/demoAccess.js';

export const standalonePilotTicketsPath='/standalone/qpms-test-tickets';

// Discover a link, not a role. The existing live endpoint makes the decision
// for the authenticated account; no ticket bodies are fetched by the sidebar.
export function useStandalonePilotTicketsAccess(user){
 const key=user?.id&&user?.profileId&&canAccessNavRoute(user,standalonePilotTicketsPath)&&!isDemoUser(user)
  ?user.id+':'+user.profileId:null;
 const [authorizedKey,setAuthorizedKey]=useState(null);
 useEffect(()=>{
  if(!key)return;
  const c=new AbortController();
  authenticatedApiRequest({url:'/api/standalone/site-master/pilot-tickets',method:'HEAD',signal:c.signal})
   .then(r=>{if(!c.signal.aborted)setAuthorizedKey(r.status===200?key:null);})
   .catch(()=>{if(!c.signal.aborted)setAuthorizedKey(null);});
  return()=>c.abort();
 },[key]);
 return Boolean(key&&key===authorizedKey);
}
