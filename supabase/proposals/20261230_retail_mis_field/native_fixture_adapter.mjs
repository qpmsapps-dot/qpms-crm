// Disposable native PostgreSQL adapter for the existing six fixture suites.
// Only synthetic fixture data; no production credentials, network, or mounts.
// psql processes are short-lived; retain exactly the fixture's explicit
// role/GUC changes in JS and reapply them before each statement.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
const docker=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],maxBuffer:8*1024*1024,...options});
const literal=v=>v===null?'NULL':Array.isArray(v)?(v.length?'ARRAY['+v.map(literal).join(',')+']':'ARRAY[]::text[]'):typeof v==='boolean'?(v?'TRUE':'FALSE'):typeof v==='number'?String(v):"'"+(typeof v==='object'?JSON.stringify(v):String(v)).replaceAll("'","''")+"'";
export class PGlite {
 constructor(){
  this.name='qpms-mis-native-'+randomUUID().slice(0,10);
  this.role='postgres';this.auth='';this.closed=false;
  docker(['run','--detach','--name',this.name,'--network','none','--tmpfs','/var/lib/postgresql/data','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:17']);
  this.onExit=()=>{try{docker(['rm','--force',this.name])}catch{}};
  process.once('exit',this.onExit);
  this.ready=(async()=>{for(let i=0;i<100;i++){try{docker(['exec',this.name,'pg_isready','-h','127.0.0.1','-U','postgres']);return}catch{await new Promise(r=>setTimeout(r,200))}}throw Error('isolated native PostgreSQL not ready');})();
 }
 async raw(sql){
  await this.ready;
  const prefix="\\o /dev/null\nSET standard_conforming_strings=on;\nSELECT set_config('request.jwt.claim.sub',"+literal(this.auth)+",false);\nSET ROLE "+this.role+";\n\\o\n";
  try{return docker(['exec','-i',this.name,'psql','-X','-U','postgres','-qAt','-v','ON_ERROR_STOP=1'],{input:prefix+sql+'\n'}).trim();}
  catch(e){throw Error(String(e.stderr||e.message).trim());}
 }
 async exec(sql){
  const normalized=sql.trim().replace(/;$/,'');
  if(/^RESET ROLE;\s*SET ROLE (postgres|anon|authenticated|service_role)$/i.test(normalized)){
   this.role=normalized.match(/SET ROLE (postgres|anon|authenticated|service_role)$/i)[1];return;
  }
  if(/^RESET ROLE$/i.test(normalized)){this.role='postgres';return;}
  return await this.raw(sql);
 }
 async query(statement,params=[]){
  if(/^select set_config\('request.jwt.claim.sub',\$1,false\)$/i.test(statement.trim())){this.auth=params[0]||'';return {rows:[{set_config:this.auth}]};}
  const sql=statement.trim().replace(/;$/,'').replace(/\$(\d+)/g,(_,n)=>{
   if(Number(n)>params.length)throw Error('unbound fixture parameter '+n);
   return literal(params[Number(n)-1]);
  });
  const read=/^select\b/i.test(sql), returning=/^(insert|update|delete)\b/i.test(sql)&&/\breturning\b/i.test(sql);
  if(!read&&!returning){await this.raw(sql+';');return {rows:[]};}
  const query=read?'SELECT row_to_json(fixture_row) FROM ('+sql+') fixture_row;':'WITH fixture_row AS ('+sql+') SELECT row_to_json(fixture_row) FROM fixture_row;';
  const output=await this.raw(query);return {rows:output?output.split('\n').map(JSON.parse):[]};
 }
 async close(){if(this.closed)return;this.closed=true;process.removeListener('exit',this.onExit);docker(['rm','--force',this.name]);}
}
