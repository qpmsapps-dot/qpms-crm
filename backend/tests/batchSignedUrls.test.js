import test from 'node:test';import assert from 'node:assert/strict';
import {batchSignedUrls} from '../services/batchSignedUrls.js';
test('50 authorized references become one signing call; exact URL shape and missing paths are preserved',async()=>{
 const refs=Array.from({length:50},(_,i)=>({bucket:'private',path:'authorized/'+i}));
 const calls=[];
 const db={storage:{from(bucket){return {async createSignedUrls(paths,ttl){calls.push({bucket,paths,ttl});return {data:paths.map(path=>({path,signedUrl:'https://example.test/'+path})).reverse()};}};}}};
 const result=await batchSignedUrls(db,refs,300);
 assert.equal(calls.length,1);assert.equal(calls[0].ttl,300);
 assert.deepEqual(result.map(r=>r.signedUrl),refs.map(r=>'https://example.test/'+r.path));
});
test('deduplicate paths within a bucket, preserve failures and prevent cross-path URL assignment',async()=>{
 const calls=[];
 const db={storage:{from(bucket){return {async createSignedUrls(paths){calls.push([bucket,paths]);return {data:paths.flatMap(path=>path==='missing'?[]:path==='denied'?[{path,error:'denied'}]:[{path,signedUrl:'https://example.test/'+bucket+'/'+path}]).concat({path:'unrequested',signedUrl:'https://example.test/secret'})};}};}}};
 const refs=[{bucket:'a',path:'x'},{bucket:'a',path:'x'},{bucket:'b',path:'x'},{bucket:'a',path:'missing'},{bucket:'a',path:'denied'}];
 const result=await batchSignedUrls(db,refs,120);
 assert.deepEqual(calls,[['a',['x','missing','denied']],['b',['x']]]);
 assert.deepEqual(result.map(r=>r.signedUrl),['https://example.test/a/x','https://example.test/a/x','https://example.test/b/x',null,null]);
});
test('bounded batch does not lose objects at chunk boundaries or hide a strict thrown error',async()=>{
 const refs=Array.from({length:205},(_,i)=>({bucket:'a',path:String(i)}));let n=0;
 const db={storage:{from(){return {async createSignedUrls(paths){n++;return {data:paths.map(path=>({path,signedUrl:'https://example.test/'+path}))};}};}}};
 assert.equal((await batchSignedUrls(db,refs,120)).length,205);assert.equal(n,3);
 const failed={storage:{from(){return {async createSignedUrls(){throw Error('network');}};}}};
 await assert.rejects(()=>batchSignedUrls(failed,refs,120),/network/);
 assert.ok((await batchSignedUrls(failed,refs,120,{tolerateThrown:true})).every(r=>r.signedUrl===null));
});
