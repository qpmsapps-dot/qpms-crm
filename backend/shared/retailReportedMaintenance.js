// Reference-only reported measures: never feed these into canonical store counts.
export function mayReadReportedMaintenance({isAdmin,profile,stores}){
 if(!isAdmin||profile?.is_active!==true||String(profile.status||'').toUpperCase()!=='ACTIVE')return false;
 const fullRegion=states=>states.includes('TN')&&states.includes('PY');
 if(Array.isArray(profile._retailRoleStates)&&!fullRegion(profile._retailRoleStates))return false;
 return Array.isArray(stores)&&fullRegion(stores.map(s=>s.state));
}
export function latestReportedMaintenance(rows,range){
 const seen=new Set();
 return (Array.isArray(rows)?rows:[]).filter(row=>{
  if(row.reporting_state!=='TN'||!['CM','PM'].includes(row.kind)||row.reported_on<range.from||row.reported_on>range.to)return false;
  const key=row.reporting_state+':'+row.kind;
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}
