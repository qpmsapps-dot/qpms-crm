import assert from 'node:assert/strict';
import test from 'node:test';
import {compressStandalonePhoto, MAX_STANDALONE_PHOTO_BYTES} from '../src/utils/standalonePhoto.js';

const mockGlobals = (t, document, Image) => {
 for (const [key,value] of Object.entries({document,Image})) {
  const prev=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
  t.after(()=>{if(prev)Object.defineProperty(globalThis,key,prev);else delete globalThis[key];});
 }
};
const jpegHeader = Uint8Array.of(255,216,255,224,0,0,0,0,0,0,0,0);
const imageFile = (length,header=jpegHeader,type='image/jpeg') =>
 new File([header, new Uint8Array(length-header.length)], 'example.jpg',{type});

test('rejects unstated formats, false image headers and sources over the local safety limit',async()=>{
 await assert.rejects(compressStandalonePhoto(imageFile(20,jpegHeader,'image/gif')),/Choose a JPEG/);
 await assert.rejects(compressStandalonePhoto(imageFile(30,new Uint8Array(12))),/Choose a JPEG/);
 await assert.rejects(compressStandalonePhoto(imageFile(40_000_001)),/too large to prepare/);
});

test('accepts a source over 5 MB, downscales and retries encoding to fit the upload budget',async(t)=>{
 const dimensions=[], revoked=[];
 const canvas={width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}}),toBlob(fn,type,quality){
  dimensions.push([this.width,this.height,quality]);
  fn(new Blob([new Uint8Array(dimensions.length===1?1_200_000:500_000)],{type}));
 }};
 t.mock.method(URL,'createObjectURL',()=> 'blob:photo');
 t.mock.method(URL,'revokeObjectURL',url=>revoked.push(url));
 mockGlobals(t,{createElement:()=>canvas},class {style={};naturalWidth=4000;naturalHeight=3000;set src(_){queueMicrotask(()=>this.onload());}});
 const result=await compressStandalonePhoto(imageFile(6_000_000));
 assert.deepEqual(dimensions,[[1600,1200,.86],[1600,1200,.72]]);
 assert.equal(result.type,'image/jpeg');
 assert.equal(result.name,'example.jpg');
 assert.ok(result.size<=MAX_STANDALONE_PHOTO_BYTES);
 assert.deepEqual(revoked,['blob:photo']);
});

test('does not send corrupt or excessively large decoded images for canvas processing',async(t)=>{
 t.mock.method(URL,'createObjectURL',()=> 'blob:invalid');
 const revoked=[];
 t.mock.method(URL,'revokeObjectURL',url=>revoked.push(url));
 mockGlobals(t,{createElement:()=>({getContext(){assert.fail('corrupt input reached canvas');}})},class {style={};set src(_){queueMicrotask(()=>this.onerror());}});
 await assert.rejects(compressStandalonePhoto(imageFile(20)),/could not be processed/);
 globalThis.Image=class {style={};naturalWidth=10000;naturalHeight=7000;set src(_){queueMicrotask(()=>this.onload());}};
 await assert.rejects(compressStandalonePhoto(imageFile(20)),/too many pixels/);
 assert.deepEqual(revoked,['blob:invalid','blob:invalid']);
});
