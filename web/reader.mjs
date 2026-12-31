import {Mosaic,Aperture,Ownership} from './kernels.mjs';
import {need,uint,text,hex,hash,join} from './common.mjs';
import {legacyHeader,legacy} from './legacy.mjs';
export {hash,parseEdits} from './common.mjs';
export const LIMIT=176000000;
const profiles=['','M5P3-5','M5P3-4','HA16','HRA6','HAPX','RGBA'];
const tags=['','M5P3','M5P3','HA16','HRA6','HAPX','RGBA'];
const marker=b=>hex(b.subarray(0,8))==='41493244040d0a1a';
export async function peek(prefix,total=prefix.length){
 need(prefix instanceof Uint8Array&&prefix.length<=total&&uint(total,1,LIMIT),'size limit');
 if(!marker(prefix)){
  const {h,wire,...meta}=legacyHeader(prefix,total);
  return meta;
 }
 need(prefix.length>=96,'truncated');
 // No caller-owned bytes may change while the directory digest is pending.
 prefix=new Uint8Array(prefix.subarray(0,4032));
 const d=new DataView(prefix.buffer,prefix.byteOffset,prefix.length);
 const word=i=>d.getUint32(i,true),short=i=>d.getUint16(i,true);
 const end=word(12),w=short(16),h=short(18),type=prefix[20],n=prefix[21],k=prefix[22];
 need(word(8)===total&&uint(type,1,6)&&uint(w,1,4096)&&uint(h,1,4096),'frame');
 need(k<=60&&n===1+(k?1:0)&&!prefix.subarray(23,32).some(Boolean),'directory flags');
 need(end===96+48*n+64*k&&end<total&&end<=prefix.length,'directory bounds');
 need(type<=2?w===2048&&h===2048:type===6||Math.min(w,h)>=64,'dimensions');
 const b=prefix.slice(0,end);
 need(await hash(join(b.subarray(0,32),b.subarray(64)))===hex(b.subarray(32,64)),'directory digest');
 need(k||!b.subarray(64,96).some(Boolean),'owner digest');
 const labels=[],blocks=[];
 let pos=end;
 for(let i=0;i<n;i++){
  const r=96+48*i,tag=i?'A2Q1':tags[type],size=word(r+8);
  need(text(b.subarray(r,r+4))===tag&&word(r+4)===pos&&word(r+12)===0&&pos+size<=total,'block binding');
  need(i?uint(size,11,2*w*h+65536):type<=2?uint(size,512,4000000):type<6?uint(size,81,136008272):size===4*w*h,'block extent');
  blocks.push({tag,offset:pos,size,sha256:hex(b.subarray(r+16,r+48))});pos+=size;
 }
 need(pos===total,'trailing data');
 for(let i=0;i<k;i++){
  const r=96+48*n+64*i,len=b[r+1];
  need(b[r]===i+1&&!short(r+2)&&uint(len,1,60)&&!b.subarray(r+4+len,r+64).some(Boolean),'label record');
  const s=text(b.subarray(r+4,r+4+len));
  need(/^[A-Za-z0-9\u3400-\u4DBF\u4E00-\u9FFF][A-Za-z0-9\u3400-\u4DBF\u4E00-\u9FFF._ -]*$/u.test(s)&&!labels.includes(s),'role syntax');
  labels.push(s);
 }
 return {version:'0.4',width:w,height:h,profile:profiles[type],blocks,labels,mask_sha256:k?hex(b.subarray(64,96)):null,bytes:total,header:end,verified:'directory only'};
}
export async function peekFile(file){
 need(uint(file.size,1,LIMIT),'file limit');
 // One bounded I/O for all v0.4 directories, with no payload verification here.
 const first=new Uint8Array(await file.slice(0,4032).arrayBuffer());
 if(marker(first)||first.includes(10)||first.length===file.size)return peek(first,file.size);
 return peek(new Uint8Array(await file.slice(0,65537).arrayBuffer()),file.size);
}
export async function open(input,rasterAdapter){
 need(input instanceof Uint8Array&&uint(input.length,1,LIMIT),'expected Uint8Array');
 const b=new Uint8Array(input);
 if(!marker(b))return legacy(b,rasterAdapter);
 const meta=await peek(b);
 const parts=[];
 for(const d of meta.blocks){
  const block=b.subarray(d.offset,d.offset+d.size);
  need(await hash(block)===d.sha256,'block integrity');
  parts.push(block);
 }
 const p=parts[0],{width:w,height:h,profile:f,labels}=meta;
 let owner=null,raw;
 if(parts.length===2){
  owner=Ownership(parts[1],w,h,labels.length);
  need(await hash(owner)===meta.mask_sha256,'plane digest');
  const seen=new Uint8Array(labels.length+1);
  for(const v of owner)seen[v]=1;
  need(seen.subarray(1).every(Boolean),'empty role');
 }
 if(f.startsWith('M5P3')){
  need(p[479]===(f.endsWith('-4')?4:0),'selector');
  raw=await Mosaic.open(p);
 }else if(f==='RGBA'){
  raw=p.slice();
  if(owner)for(let i=0;i<owner.length;i++)need(!owner[i]||raw[4*i+3]!==0,'transparent pixel');
 }else{
  const {doc}=await Aperture.directory(p);
  const [profile,precision]=f==='HA16'?['HA16',4]:f==='HRA6'?['HRA',6]:['APX',doc.ao_bits];
  need(doc.w===w&&doc.h===h&&doc.profile===profile&&doc.res_bits===precision,'HA extent or precision');
  const result=await Aperture.decode(p);
  raw=new Uint8Array(result.height.buffer);
  for(const key of ['h_bits','ao_bits','scale_m','offset_m'])meta[key]=doc[key];
 }
 meta.verified='full';
 return {meta,raw,owner,base:await hash(b)};
}
export function channels(doc){
 const {meta,raw,owner}=doc,{profile:f,width:w,height:h}=meta,n=w*h;
 const planes={};
 const add=(name,data,components=1,bits=8)=>{planes[name]={name,data,components,bits,w,h};};
 const rgb=(name,offset)=>{
  const b=new Uint8Array(n*3);
  for(let i=0;i<n;i++)for(let j=0;j<3;j++)b[3*i+j]=raw[offset+j*n+i];
  add(name,b,3);
 };
 if(f==='RGBA')add('albedo',raw,4);
 else if(f.startsWith('M5P3')){
  if(f==='M5P3-5')rgb('albedo',2*n);
  rgb('normal_gl',raw.length-5*n);
  add('height',new Uint16Array(raw.buffer,raw.byteOffset,n),1,16);
  add('ao',raw.subarray(raw.length-2*n,raw.length-n));
  add('roughness',raw.subarray(raw.length-n));
 }else{
  for(const [name,offset,bits]of [['height',0,meta.h_bits],['ao',n*2,meta.ao_bits]]){
   const v=new Uint16Array(raw.buffer,raw.byteOffset+offset,n);
   add(name,bits===8?new Uint8Array(v):v,1,bits);
  }
 }
 if(owner)add('ownership',owner);
 return planes;
}

