import {canonical,hash,need,uint,utf,exact,join} from './common.mjs';
import {legacyGroup} from './legacy.mjs';
export function allowed(d){
 if(!d.meta.labels.length)return [];
 if(d.legacy)return ['tint','lighten','darken','desaturate'];
 return {'RGBA':['tint'],'M5P3-5':['tint','roughness','ao'],'M5P3-4':['roughness','ao']}[d.meta.profile]||['ao'];
}
const groups=d=>d.legacy?d.legacy.steps:d.groups||[];
export const revision=d=>hash(utf(canonical([d.base,groups(d)])));
function validate(d,g){
 const ids=new Set(),k=d.meta.labels.length;
 need(Array.isArray(g)&&g.length>0&&g.length<=k,'group length');
 for(const p of g){
  need(exact(p,'amount id op value')&&uint(p.id,1,k)&&!ids.has(p.id),'owner');
  ids.add(p.id);
  need(allowed(d).includes(p.op)&&uint(p.amount,1,100),'operation');
  const depth=p.op==='ao'?d.meta.ao_bits||8:8;
  need(p.op==='tint'?typeof p.value==='string'&&/^[0-9A-F]{6}$/.test(p.value):uint(p.value,0,2**depth-1),'value');
 }
}
function paint(raw,d,g){
 const n=d.owner.length,commands=new Array(61),f=d.meta.profile;
 for(const p of g){
  const rgb=p.op==='tint'?p.value.match(/../g).map(x=>parseInt(x,16)):null;
  commands[p.id]={rgb,amount:p.amount,target:p.value,offset:p.op==='ao'?raw.length-2*n:raw.length-n};
 }
 const u16=f==='HA16'||f==='HRA6'||f==='HAPX'?new Uint16Array(raw.buffer,raw.byteOffset+n*2,n):null;
 let changed=0;
 for(let i=0;i<n;i++){
  const cmd=commands[d.owner[i]];if(!cmd)continue;
  const {rgb,amount:a,target,offset}=cmd;
  if(rgb){
   for(let c=0;c<3;c++){
    const ix=f==='RGBA'?4*i+c:(2+c)*n+i;
    const old=raw[ix];
    raw[ix]=Math.floor((old*(100-a)+rgb[c]*a+50)/100);changed+=+(old!==raw[ix]);
   }
  }else{
   const buf=u16||raw,j=u16?i:offset+i;
   const old=buf[j];
   buf[j]=Math.floor((old*(100-a)+target*a+50)/100);changed+=+(old!==buf[j]);
  }
 }
 need(changed>0,'no change');
}
function replay(d,steps){
 need(Array.isArray(steps)&&steps.length<=48&&canonical(steps).length<=262144,'history limit');
 if(d.legacy){
  const raw=d.legacy.original.slice();
  for(const group of steps)legacyGroup(raw,d.owner,d.meta.labels.length,group);
  return {...d,raw,legacy:{...d.legacy,steps}};
 }
 for(const g of steps)validate(d,g);
 const original=d.original||d.raw,raw=original.slice();
 for(const g of steps)paint(raw,d,g);
 return {...d,original,raw,groups:steps};
}
export async function applyPatch(d,patch){
 const p=structuredClone(patch);
 need(exact(p,'edits revision')&&p.revision===await revision(d),'stale revision');
 const steps=groups(d).concat([p.edits]);
 const out=replay(d,steps);
 if(d.legacy)need(out.raw.some((x,i)=>x!==d.raw[i]),'no change');
 return out;
}
export function undo(d){
 need(groups(d).length,'no edits');
 return replay(d,groups(d).slice(0,-1));
}
export async function restoreLog(d,value){
 const log=structuredClone(value);
 need(!d.legacy&&exact(log,'base format groups revision')&&log.format==='ai2d-edits/0.4'&&log.base===d.base,'wrong log');
 need(log.revision===await hash(utf(canonical([d.base,log.groups]))),'log digest');
 return replay(d,log.groups);
}
export async function saveEdits(d){
 if(d.legacy){
  const h={...d.legacy.wire,steps:groups(d)};
  h.digest=await hash(join(utf(canonical(h)),d.legacy.body));
  const head=utf(canonical(h));need(head.length<=65536,'legacy limit');
  const output=join(head,Uint8Array.of(10),d.legacy.body);
  need(output.length<=60*1024*1024,'document limit');
  return output;
 }
 return utf(canonical({format:'ai2d-edits/0.4',base:d.base,groups:groups(d),revision:await revision(d)})+'\n');
}

