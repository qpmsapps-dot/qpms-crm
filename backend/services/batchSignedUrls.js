// Batch only already-authorized object references, never expand the bucket/path
// set. Match responses by exact path, not position (missing/failed objects must
// never receive another object's URL). The bound keeps request payloads small.
export async function batchSignedUrls(client, references, seconds, { tolerateThrown = false } = {}) {
  const groups = new Map();
  const results = references.map(() => ({signedUrl:null,error:null}));
  references.forEach(({bucket,path},index)=>{
    if (!bucket || !path) return;
    if (!groups.has(bucket)) groups.set(bucket,new Map());
    const paths=groups.get(bucket);
    if (!paths.has(path)) paths.set(path,[]);
    paths.get(path).push(index);
  });
  for (const [bucket,paths] of groups) {
    const keys=[...paths.keys()];
    for (let i=0;i<keys.length;i+=100) {
      const batch=keys.slice(i,i+100);
      let result;
      try { result=await client.storage.from(bucket).createSignedUrls(batch,seconds); }
      catch(error) { if(!tolerateThrown)throw error;result={error}; }
      const byPath=new Map();
      for (const row of result.data||[]) {
        if (!batch.includes(row.path)) continue;
        // Duplicate/ambiguous results fail closed for that path.
        byPath.set(row.path,byPath.has(row.path)?null:row);
      }
      for(const path of batch){
        const row=byPath.get(path);
        const error=result.error||(row?.error?new Error(row.error):null)||(!row||!row.signedUrl?new Error('Signed evidence unavailable.'):null);
        for(const index of paths.get(path))results[index]={signedUrl:error?null:row.signedUrl,error};
      }
    }
  }
  return results;
}
