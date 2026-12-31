import {need,uint,object,exact,utf,text,hash,join,canonical} from './common.mjs';
const LEGACY='ai2d-lab/0.3';
const roundEven=x=>x%1===0.5?Math.floor(x)+(Math.floor(x)&1):Math.round(x);
function checkRows(rows){
 need(Array.isArray(rows)&&rows.length<=60,'legacy roles');
 for(const [i,r] of rows.entries()){
  need(object(r)&&r.id===i+1&&Object.keys(r).every(k=>['id','label','en','score','thing','source','review','disputed','part'].includes(k)),'role record');
  for(const k of ['label','source','en','part']){
   if(!Object.hasOwn(r,k)&&(k==='en'||k==='part'))continue;
   need(typeof r[k]==='string'&&/^[\p{L}\p{N}_ /.-]{1,64}$/u.test(r[k]),'role syntax');
  }
  if('score'in r)need(Number.isFinite(r.score)&&r.score>=0&&r.score<=1,'score');
  if('disputed'in r)need(typeof r.disputed==='boolean','review flag');
  if('review'in r){
   const top=r.review?.top;
   need(Array.isArray(top)&&top.length===3&&top.every(t=>typeof t==='string'&&/^[\p{L}\p{N}_ -]{1,48}$/u.test(t))&&r.disputed===(top[0]!==r.label),'review');
  }
 }
}
export function legacyHeader(b,total){
 const end=b.subarray(0,65537).indexOf(10);
 need(end>0&&total<=60*1024*1024,'legacy size');
 const s=text(b.subarray(0,end)),h=JSON.parse(s);
 need(exact(h,'asset base codec digest format maskBytes rows size sourceBytes steps')&&h.format===LEGACY&&h.asset===null,'legacy version');
 need(uint(h.sourceBytes,1,40*1024*1024)&&uint(h.maskBytes,1,16777216+65536)&&end+1+h.sourceBytes+h.maskBytes===total,'legacy extent');
 need(['zlib','raw'].includes(h.codec)&&Array.isArray(h.size)&&h.size.length===2&&h.size.every(x=>uint(x,1,8192))&&h.size[0]*h.size[1]<=16777216,'legacy dimensions');
 checkRows(h.rows);
 // Check object uniqueness independently from key order and insignificant whitespace.
 const count=v=>Array.isArray(v)?v.reduce((n,x)=>n+count(x),0):object(v)?Object.values(v).reduce((n,x)=>n+1+count(x),0):0;
 need(count(h)===(s.replace(/"(?:\\.|[^"\\])*"/g,'""').match(/:/g)||[]).length,'duplicate legacy key');
 // Use v0.3 J spellings for optional descriptive numbers such as 1.0 or 1e-05.
 const wire=JSON.parse(s,(k,x,c)=>{
  if(typeof x==='number'&&c?.source&&typeof JSON.rawJSON==='function'&&/[.eE]/.test(c.source)){
   need(Number.isFinite(x)&&!['id','amount','sourceBytes','maskBytes'].includes(k),'fractional integer field');
   let number=Object.is(x,-0)?'-0.0':String(x);
   if(x!==0&&(Math.abs(x)<1e-4||Math.abs(x)>=1e16)){
    const [m,e]=x.toExponential().split('e');
    number=m+'e'+(Number(e)<0?'-':'+')+String(Math.abs(Number(e))).padStart(2,'0');
   }else if(Number.isInteger(x)&&!Object.is(x,-0))number+='.0';
   return JSON.rawJSON(number);
  }
  return x;
 });
 need(wire.size.every(Number.isInteger),'integer dimensions');
 return {h,wire,header:end+1,version:'0.3',profile:'RGBA',width:h.size[0],height:h.size[1],labels:h.rows.map(r=>r.label),verified:'unverified legacy hint'};
}
async function inflate(src,n){
 const stream=new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
 const out=new Uint8Array(n);
 let i=0;
 try{
  for(;;){
   const {done,value}=await stream.read();if(done)break;
   need(i+value.length<=n,'mask overflow');out.set(value,i);i+=value.length;
  }
  need(i===n,'short mask');return out;
 }finally{await stream.cancel().catch(()=>{});}
}
function typeOfImage(b,w,h){
 need(b.length>=20,'raster header');
 const view=new DataView(b.buffer,b.byteOffset,b.length);
 const extent=(x,y)=>need((x===w&&y===h)||(x===h&&y===w),'encoded dimensions');
 if(view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a){
  need(b.length>=33&&view.getUint32(8)===13&&view.getUint32(12)===0x49484452&&b[24]<=8,'PNG header');
  extent(view.getUint32(16),view.getUint32(20));
  for(let n=8;n+12<=b.length;){
   const size=view.getUint32(n),type=view.getUint32(n+4);
   need(n+12+size<=b.length&&type!==0x6163544c&&(n===8||type!==0x49484452),'invalid static PNG');
   n+=12+size;
  }
  return 'image/png';
 }
 if(b[0]===255&&b[1]===216&&b[2]===255){
  let n=2,frame=false;
  while(n<b.length){
   need(b[n]===255,'JPEG marker');
   while(b[n]===255)n++;
   const m=b[n++];
   if(m===0xda||m===0xd9)break;
   if(m===1||(m>=0xd0&&m<=0xd7))continue;
   const size=view.getUint16(n);
   need(size>=2&&n+size<=b.length,'JPEG extent');
   if(m>=0xc0&&m<=0xcf&&![0xc4,0xc8,0xcc].includes(m)){
    need(!frame&&size>=8&&b[n+2]===8&&[1,3].includes(b[n+7]),'JPEG frame');
    extent(view.getUint16(n+5),view.getUint16(n+3));frame=true;
   }
   n+=size;
  }
  need(frame,'JPEG SOF');return 'image/jpeg';
 }
 need(view.getUint32(0)===0x52494646&&view.getUint32(8)===0x57454250&&view.getUint32(4,true)+8===b.length,'unsupported image');
 let n=12,frame=false;
 while(n+8<=b.length){
  const type=view.getUint32(n),size=view.getUint32(n+4,true);
  n+=8;
  need(n+size<=b.length&&type!==0x414e494d&&type!==0x414e4d46,'invalid static WebP');
  if(type===0x56503858){
   need(n===20&&size===10&&!(b[n]&2),'WebP extent');
   extent(1+(view.getUint32(n+4,true)&0xffffff),1+(view.getUint32(n+6,true)>>>8));
  }else if(type===0x5650384c){
   need(!frame&&size>=5&&b[n]===47,'VP8L header');
   const v=view.getUint32(n+1,true);extent(1+(v&16383),1+((v>>>14)&16383));frame=true;
  }else if(type===0x56503820){
   need(!frame&&size>=10,'VP8 header');
   extent(view.getUint16(n+6,true)&16383,view.getUint16(n+8,true)&16383);frame=true;
  }
  n+=size+(size&1);
 }
 need(frame&&n===b.length,'WebP stream');return 'image/webp';
}
// A decoder may ignore EXIF on WebP or expose a rotated display size.
// Work in coded coordinates and apply the same TIFF orientation to RGBA exactly once.
function orientation(src,type){
 const v=new DataView(src.buffer,src.byteOffset,src.length);
 function tiff(start,size){
  const end=start+size;
  if(end>src.length||size<8)return 0;
  if(v.getUint32(start)===0x45786966&&v.getUint16(start+4)===0)start+=6;
  if(end-start<8)return 0;
  const order=v.getUint16(start),le=order===0x4949;
  if(!le&&order!==0x4d4d||v.getUint16(start+2,le)!==42)return 0;
  const off=start+v.getUint32(start+4,le);
  if(off<start+8||off+2>end)return 0;
  const count=v.getUint16(off,le);
  for(let j=0;j<count;j++){
   const pos=off+2+j*12;
   if(pos+12>end)break;
   if(v.getUint16(pos,le)===274&&v.getUint16(pos+2,le)===3&&v.getUint32(pos+4,le)===1){
    const value=v.getUint16(pos+8,le);return value>=1&&value<=8?value:0;
   }
  }
  return 0;
 }
 if(type==='image/jpeg'){
  for(let n=2;n<src.length;){
   while(src[n]===255)n++;
   const id=src[n++];if(id===0xda||id===0xd9||n+2>src.length)break;
   if(id===1||id>=0xd0&&id<=0xd7)continue;
   const size=v.getUint16(n);
   if(size<2||n+size>src.length)break;
   if(id===0xe1&&size>=8&&v.getUint32(n+2)===0x45786966){
    const t=tiff(n+2,size-2);if(t)return t;
   }
   n+=size;
  }
 }else{
  const webp=type==='image/webp';
  for(let n=webp?12:8;n+8<=src.length;){
   const size=v.getUint32(n+(webp?4:0),webp);
   if(v.getUint32(n+(webp?0:4))===(webp?0x45584946:0x65584966))return tiff(n+8,size);
   n+=size+(webp?8+(size&1):12);
  }
 }
 return 0;
}
async function raster(src,type,w,h){
 need(typeof ImageDecoder==='function','use a browser with WebCodecs for legacy images');
 const o=orientation(src,type)||1;
 const d=new ImageDecoder({data:src,type,colorSpaceConversion:'none',preferAnimation:false});
 try{
  await d.tracks.ready;
  need(d.tracks.selectedTrack.frameCount===1,'static image only');
  const {image}=await d.decode({frameIndex:0,completeFramesOnly:true});
  try{
   const a=image.codedWidth,b=image.codedHeight;
   need((o>=5?a===h&&b===w:a===w&&b===h),'raster dimensions');
   const bytes=new Uint8Array(w*h*4);
   await image.copyTo(bytes,{format:'RGBA',layout:[{offset:0,stride:a*4}]});
   if(o===1)return bytes;
   const source=new Uint32Array(bytes.buffer),out=new Uint32Array(w*h);
   for(let y=0;y<b;y++)for(let x=0;x<a;x++){
    const tx=o>=5?(o===6||o===7?b-1-y:y):(o===2||o===3?a-1-x:x);
    const ty=o>=5?(o===7||o===8?a-1-x:x):(o===3||o===4?b-1-y:y);
    out[ty*w+tx]=source[y*a+x];
   }
   return new Uint8Array(out.buffer);
  }finally{image.close();}
 }finally{d.close();}
}
export function legacyGroup(px,owner,k,g){
 need(Array.isArray(g)&&g.length>=1&&g.length<=k,'legacy group');
 const byId=new Map();
 for(const o of g){
  need(exact(o,'amount id op value')||exact(o,'amount id op style value'),'operation');
  need(uint(o.id,1,k)&&!byId.has(o.id)&&uint(o.amount,1,100),'ID or amount');
  need(!Object.hasOwn(o,'style')||o.style==='legacy'||o.style==='pigment112'&&o.op==='tint','style');
  need(o.op==='tint'?typeof o.value==='string'&&/^[0-9A-F]{6}$/.test(o.value):['lighten','darken','desaturate'].includes(o.op)&&o.value===null,'target');
  const v=o.value?o.value.match(/../g).map(s=>parseInt(s,16)):[0,0,0];
  byId.set(o.id,{o,v,t:v[0]*.2126+v[1]*.7152+v[2]*.0722});
 }
 let changes=0;
 for(let i=0;i<owner.length;i++){
  const item=byId.get(owner[i]);if(!item)continue;
  const {o,v,t}=item,j=i*4,l=px[j]*.2126+px[j+1]*.7152+px[j+2]*.0722;
  for(let c=0;c<3;c++){
   let d;
   if(o.op==='tint'){
    const a=Math.min(1,l/Math.max(t,.00001)),b=Math.max(0,(l-t)/Math.max(255-t,.00001));
    d=a*(1-b)*v[c]+255*b;
    if(o.style==='pigment112')d=l<=112?l/112*v[c]:v[c]+(l-112)/143*(255-v[c]);
    else if(o.style!=='legacy'&&v[0]===v[1]&&v[1]===v[2])d=l<128?l/128*t:t+(l-128)/127*(255-t);
   }else d=o.op==='lighten'?255:o.op==='darken'?0:l;
   const old=px[j+c];px[j+c]=roundEven(Math.max(0,Math.min(255,old+(o.amount/100)*(d-old))));
   changes+=+(px[j+c]!==old);
  }
 }
 return changes;
}
export async function legacy(b,adapter=raster){
 const {wire,h,header,width:w,height:y,...meta}=legacyHeader(b,b.length);
 const body=b.subarray(header),src=body.subarray(0,h.sourceBytes),z=body.subarray(src.length);
 delete wire.digest;
 need(await hash(join(utf(canonical(wire)),body))===h.digest,'document digest');
 const owner=h.codec==='raw'?z.slice():await inflate(z,w*y);
 need(owner.length===w*y,'raw extent');
 const seen=new Uint8Array(h.rows.length+1);
 for(const id of owner){need(id<seen.length,'bad ID');seen[id]=1;}
 need(seen.subarray(1).every(Boolean),'missing region');
 const mask_sha256=await hash(owner);
 need(await hash(utf(canonical([LEGACY,await hash(src),mask_sha256,wire.rows,null])))===h.base,'base digest');
 need(Array.isArray(h.steps)&&h.steps.length<=48,'history bound');
 const original=await adapter(src,typeOfImage(src,w,y),w,y);
 need(original instanceof Uint8Array&&original.length===w*y*4,'raster');
 for(let i=0;i<owner.length;i++)need(!owner[i]||original[4*i+3]!==0,'alpha lock');
 const raw=original.slice();
 for(const g of h.steps)legacyGroup(raw,owner,h.rows.length,g);
 return {meta:{...meta,width:w,height:y,header,mask_sha256,bytes:b.length,verified:'full'},raw,owner,base:h.base,legacy:{wire,body,original,steps:h.steps}};
}



