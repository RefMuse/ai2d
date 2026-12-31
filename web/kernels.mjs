/* AI2D × AI3D M5P3. Signed integer semantics mirror the mathematical reference.
 * Strict 2K profile. No WebAssembly, shader compiler, network, or external dependencies.
 * Returned bytes: little-endian Q8.8 H, planar sRGB, signed-vector XYZ mapped to 0..255, visibility, roughness.
 */
const Mosaic=(function(G){
'use strict';
const W=2048,N=W*W,M=W-1,F=512,slots=4096,L=8388608;
const bad=(x,why)=>{if(!x)throw new Error('M5P3 '+why)};
const le=(b,j)=>b[j]+256*b[j+1];
const u32=(b,j)=>(b[j]|b[j+1]<<8|b[j+2]<<16|b[j+3]<<24)>>>0;
const i8=v=>v<<24>>24;
const signed=(b,j)=>b[j]|b[j+1]<<8|i8(b[j+2])<<16;
const sat=v=>v<0?0:v>255?255:v;
const clip=v=>v< -510?-510:v>510?510:v;
function hex(b){let s='';for(const v of b)s+=v.toString(16).padStart(2,'0');return s}
function head(p){return directory(p,p.length)}
// Metadata-only reads may pass exactly 512 bytes and the length from the file handle.
// A header alone never authenticates the asset. Use open() to verify the full payload.
function directory(p,size){
 bad(p instanceof Uint8Array&&(p.length===F||p.length===size)&&Number.isInteger(size)&&size>=F&&size<=4000000&&u32(p,0)===0x3350354d&&le(p,4)===512&&le(p,6)===W,'magic');
 bad(p[15]>=1&&p[15]<=3&&p[57]<64&&le(p,52)>0&&le(p,52)<=720&&le(p,54)>0&&le(p,54)<=720&&u32(p,60)===size,'extent');
 bad(!p[367]&&p[474]<=32&&p[475]<=1&&(p[479]===0||p[479]===4),'profile');
 if(p[479]===4){
  bad(!p[56]&&!((p[57]|p[58])&46)&&p.subarray(176,208).every((v,i)=>v===p[208+i]),'physical flags');
  for(const [a,b] of [[106,112],[128,176],[304,400],[465,474]])bad(!p.subarray(a,b).some(Boolean),'physical fields');
 }
 if(p[476]===1)bad(!le(p,106)&&!u32(p,108)&&!le(p,477),'profile');
 else{
  bad(p[476]===2&&p[477]<=16&&[0,1,2,4].includes(p[478]),'kernel');
  for(let i=0;i<6;i++)bad(Math.abs(i8(p[106+i]))<=96&&(i%3<p[15]||!p[106+i]),'gain');
 }
 if(le(p,58)){
  bad(p[476]===2&&(p[58]&192)===128&&(p[58]&63)!==0,'predictor');
  for(let j=0;j<2;j++)bad(!!((p[59]>>(4*j))&15)===!!(p[58]&p[57]&(1<<j)),'index step');
 }
 let pos=512,memory=0;
 const dims=[],sizes=[];
 for(let i=0;i<7;i++){
  if(i<6)bad(p[9+i]>=6&&p[9+i]<=10,'size');
  const n=i===6?u32(p,44):1<<(2*p[9+i]),bl=u32(p,16+4*i);
  if(p[479]===4&&((46>>i)&1)){bad(!bl&&p[9+i]===6,"physical layout");memory+=n;sizes.push(0);dims.push(64);continue;}
  bad(n>=1&&n<=1048576&&bl>=528&&bl<=528+2*n&&pos+bl<=size,'plane');
  memory+=n;pos+=bl;sizes.push(bl);if(i<6)dims.push(1<<p[9+i]);
 }
 bad(pos===size&&memory<=3600000,'budget');
 let bound=0;
 for(let i=0;i<21;i++)bound+=Math.abs(le(p,64+i*2)<<16>>16);
 bad(bound<=120000,'horizon');
 for(let j=462;j<471;j++)bad(Math.abs(i8(p[j]))<=64,'tone');
 for(let j=0;j<16;j++){
  const a=p[176+j],b=p[192+j],c=p[208+j],d=p[224+j];
  if((j&3)<p[15])bad(a+b>0&&a+b<=63&&c+d>0&&c+d<=63&&a*d===b*c,'link');
  else bad(!(a|b|c|d),'unused');
  bad(Math.abs(i8(p[256+j]))<=70&&Math.abs(i8(p[272+j]))<=(p[476]===2&&(j&3)<p[15]?96:0)&&Math.abs(i8(p[288+j]))<=28,'surface');
 }
 for(let j=0;j<9;j++)bad(Math.abs(signed(p,340+3*j))<=N&&u32(p,304+4*j)<=N*255,'palette');
 return {asset:p[8],profile:p[476],size,owners:p[15],dims,sizes,memory,source:hex(p.subarray(368,400)),lock:hex(p.subarray(400,432)),sha:hex(p.subarray(480,512))};
}
async function digest(bytes){
 const api=G.crypto;
 bad(api&&api.subtle,'missing digest service');
 return hex(new Uint8Array(await api.subtle.digest('SHA-256',bytes)));
}
async function verify(b){
 const h=head(b);

 const q=new Uint8Array(b.length-32);q.set(b.subarray(0,480));q.set(b.subarray(512),480);
 bad(await digest(q)===h.sha,'digest');return h;
}
function unans(b,off,end,x,t,r){
 let n=0;
 for(let i=0;i<256;i++){
  let f=le(b,off+i*2);
  bad(n+f<=slots,'histogram');
  for(let j=0;j<f;j++)t[n++]=i|((f-1)<<8)|(j<<20);
 }
 bad(n===slots,'total');
 for(let i=0;i<4;i++){r[i]=u32(b,off+512+4*i);bad(r[i]>=L&&r[i]<2147483648,'state')}
 let pos=off+528;
 for(let j=0;j<x.length;j++){
  const y=r[j&3],v=t[y&4095];
  x[j]=v&255;
  let z=(((v>>>8)&4095)+1)*(y>>>12)+(v>>>20);
  if(z<L){
   if(pos>=end)throw Error('truncated');
   z=z*256+b[pos++];
   if(z<L){
    if(pos>=end)throw Error('truncated');
    z=z*256+b[pos++];
   }
  }
  r[j&3]=z;
 }
 bad(pos===end&&r[0]===L&&r[1]===L&&r[2]===L&&r[3]===L,'tail');
}
function spatial(v,w,j,weighted,step){
 for(let y=0;y<v.length;y+=w){
  let l=0,ul=0;
  for(let i=y;i<y+w;i++){
   const u=y?v[i-w]:0,ur=y&&i+1<y+w?v[i-w+1]:0;
   const a=weighted?(j===0?(5*l+4*u-2*ul+ur+4)>>3:(2*l+u+ur+2)>>2):
    l+u-Math.max(Math.min(l,u),Math.min(Math.max(l,u),ul));
   l=v[i]=(v[i]+a)&255;ul=u;
  }
 }
 if(step>1)for(let i=0;i<v.length;i++){
  const z=v[i]*step;if(z>255)throw Error('macro step');v[i]=z;
 }
}
function unpack(p,meta,buffers){
 let pos=512;
 const {planes,tab,states,at}=buffers;
 for(let j=0;j<7;j++){
  const v=planes[j],next=pos+meta.sizes[j];
  if(next===pos){v.fill(0);continue;}
  unans(p,pos,next,v,tab,states);pos=next;
  if(j<6&&(p[58]>>j&1)){
   spatial(v,meta.dims[j],j,(p[57]>>j)&1,j<2?(p[59]>>(j*4))&15:0);
  }else if(j<6&&(p[57]>>j&1)){
   const d=meta.dims[j];
   for(let y=0;y<v.length;y+=d){
    let left=0;
    for(let i=y;i<y+d;i++){left+=v[i];v[i]=left+(y?v[i-d]:0)}
   }
  }
  if(j===4||j===5)for(let i=0;i<v.length;i++)if(v[i]>127)throw Error('envelope');
 }
 const tok=planes[6];let off=0;
 for(let y=0;y<W;y++){
  at[y]=off;let prev=-1;
  for(let x=0;x<W;){
   if(off>=tok.length)throw Error('truncated labels');
   let a=tok[off++];
   if(a&128){if(!tok[off])throw Error('label length');a=(a&127)+(tok[off++]<<7)}
   if((a&3)>=meta.owners||(a&7)===prev)throw Error('label id');
   x+=1+(a>>3);if(x>W)throw Error('overflow');prev=a&7;
  }
 }
 at[W]=off;bad(off===tok.length,'extra labels');
}
function expand(s,y,row){
 const b=s.planes[6];let x=0;
 for(let j=s.at[y];j<s.at[y+1];){
  let v=b[j++];if(v&128)v=(v&127)+(b[j++]<<7);
  let n=(v>>3)+1;
  if(n<=8){for(let i=0;i<n;i++)row[x++]=v&7}
  else{row.fill(v&7,x,x+n);x+=n}
 }
}
function hor(out,source,offset,d){
 const step=1<<d,n=W>>d;
 for(let x=0;x<n;x++){
  const a=source[offset+x],v=source[offset+((x+1)&(n-1))]-a;
  let q=step*(2*a+1)+v;
  for(let j=0;j<step;j++,q+=v*2)out[(x*step+(step>>1)+j)&M]=q>>(d+1);
 }
}
function sharp(out,a,b,c,d,e,f){
 for(let i=0;i<W;i++)out[i]=sat((4*a[i]-17*b[i]+114*c[i]+35*d[i]-9*e[i]+f[i]+64)>>7);
}
function smoothRow(s,j,y,begin){
 const cy=y>>1,k=(y&1)?1:-1,t=s.zoom[j],v=s.planes[j];
 const rows=s.ptrs;
 for(let l=0;l<6;l++){
  const idx=(cy+(l-2)*k)&1023,r=rows[l]=t[idx&7];
  if(begin||l===5){
   let o=idx*1024;
   for(let x=0;x<1024;x++){
    const a=v[o+((x-3)&1023)],b=v[o+((x-2)&1023)],c=v[o+((x-1)&1023)],d=v[o+x],e=v[o+((x+1)&1023)],f=v[o+((x+2)&1023)],g=v[o+((x+3)&1023)];
    r[x*2]=sat((4*f-17*e+114*d+35*c-9*b+a+64)>>7);
    r[x*2+1]=sat((4*b-17*c+114*d+35*e-9*f+g+64)>>7);
   }
  }
 }
 sharp(s.row[j],...rows);
}
function macroRow(s,p,y,begin=y===0){
 for(let i=0;i<6;i++){
  let d=11-p[9+i];
  if(d===1&&i<2&&p[475]){smoothRow(s,i,y,begin);continue}
  let step=1<<d,k=(y-(step>>1))&M,sy=k>>d,scale=W>>d,t=2*(k&(step-1))+1;
  const a=s.lr[i][sy&1],b=s.lr[i][1-(sy&1)],out=s.row[i];
  if(begin)hor(a,s.planes[i],sy*scale,d);
  if(t===1||begin)hor(b,s.planes[i],((sy+1)&(scale-1))*scale,d);
  const q=2*step-t;
  for(let x=0;x<W;x++)out[x]=(q*a[x]+t*b[x]+step)>>(d+1);
 }
}

function noiseRow(t,seed,y,spike){
 const base=seed+((y&M)<<11);
 for(let i=0;i<W;i++){
  let a=base+i;
  a=Math.imul(a^(a>>>16),0x7feb352d);a=Math.imul(a^(a>>>15),0x846ca68b);a^=a>>>16;
  let v=a&255;
  t[4+i]=v+((a>>>8)&255)+((a>>>16)&255)+(a>>>24)-510+((((v>=238?208:0)-15)*spike+16)>>5);
 }
 for(let k=0;k<4;k++){t[k]=t[k+W];t[k+W+4]=t[k+4]}
}
function orbit(s,p,y,n=W){
 const a=s.ma,b=s.mb,rr=s.ring;
 const r0=rr[(y+12)&15],r1=rr[(y+13)&15],r2=rr[(y+14)&15],r3=rr[(y+15)&15],r4=rr[(y+16)&15],r5=rr[(y+17)&15],r6=rr[(y+18)&15],r7=rr[(y+19)&15],r8=rr[(y+20)&15];
 const a0=i8(p[432]),b0=i8(p[447]);
 const a1=i8(p[433]),b1=i8(p[448]);
 const a2=i8(p[434]),b2=i8(p[449]);
 const a3=i8(p[435]),b3=i8(p[450]);
 const a4=i8(p[436]),b4=i8(p[451]);
 const a5=i8(p[437]),b5=i8(p[452]);
 const a6=i8(p[438]),b6=i8(p[453]);
 const a7=i8(p[439]),b7=i8(p[454]);
 const a8=i8(p[440]),b8=i8(p[455]);
 const a9=i8(p[441]),b9=i8(p[456]);
 const a10=i8(p[442]),b10=i8(p[457]);
 const a11=i8(p[443]),b11=i8(p[458]);
 const a12=i8(p[444]),b12=i8(p[459]);
 const a13=i8(p[445]),b13=i8(p[460]);
 const a14=i8(p[446]),b14=i8(p[461]);
 for(let x=0;x<n;x++){
  let u=0,v=0,c=0;
  c=(r4[x+4])|0;u=(u+Math.imul(c,a0))|0;v=(v+Math.imul(c,b0))|0;
  c=(r4[x+3]+r3[x+4]+r5[x+4]+r4[x+5])|0;u=(u+Math.imul(c,a1))|0;v=(v+Math.imul(c,b1))|0;
  c=(r3[x+3]+r5[x+3]+r3[x+5]+r5[x+5])|0;u=(u+Math.imul(c,a2))|0;v=(v+Math.imul(c,b2))|0;
  c=(r4[x+2]+r2[x+4]+r6[x+4]+r4[x+6])|0;u=(u+Math.imul(c,a3))|0;v=(v+Math.imul(c,b3))|0;
  c=(r3[x+2]+r5[x+2]+r2[x+3]+r6[x+3]+r2[x+5]+r6[x+5]+r3[x+6]+r5[x+6])|0;u=(u+Math.imul(c,a4))|0;v=(v+Math.imul(c,b4))|0;
  c=(r2[x+2]+r6[x+2]+r2[x+6]+r6[x+6])|0;u=(u+Math.imul(c,a5))|0;v=(v+Math.imul(c,b5))|0;
  c=(r4[x+1]+r1[x+4]+r7[x+4]+r4[x+7])|0;u=(u+Math.imul(c,a6))|0;v=(v+Math.imul(c,b6))|0;
  c=(r3[x+1]+r5[x+1]+r1[x+3]+r7[x+3]+r1[x+5]+r7[x+5]+r3[x+7]+r5[x+7])|0;u=(u+Math.imul(c,a7))|0;v=(v+Math.imul(c,b7))|0;
  c=(r2[x+1]+r6[x+1]+r1[x+2]+r7[x+2]+r1[x+6]+r7[x+6]+r2[x+7]+r6[x+7])|0;u=(u+Math.imul(c,a8))|0;v=(v+Math.imul(c,b8))|0;
  c=(r1[x+1]+r7[x+1]+r1[x+7]+r7[x+7])|0;u=(u+Math.imul(c,a9))|0;v=(v+Math.imul(c,b9))|0;
  c=(r4[x+0]+r0[x+4]+r8[x+4]+r4[x+8])|0;u=(u+Math.imul(c,a10))|0;v=(v+Math.imul(c,b10))|0;
  c=(r3[x+0]+r5[x+0]+r0[x+3]+r8[x+3]+r0[x+5]+r8[x+5]+r3[x+8]+r5[x+8])|0;u=(u+Math.imul(c,a11))|0;v=(v+Math.imul(c,b11))|0;
  c=(r2[x+0]+r6[x+0]+r0[x+2]+r8[x+2]+r0[x+6]+r8[x+6]+r2[x+8]+r6[x+8])|0;u=(u+Math.imul(c,a12))|0;v=(v+Math.imul(c,b12))|0;
  c=(r1[x+0]+r7[x+0]+r0[x+1]+r8[x+1]+r0[x+7]+r8[x+7]+r1[x+8]+r7[x+8])|0;u=(u+Math.imul(c,a13))|0;v=(v+Math.imul(c,b13))|0;
  c=(r0[x+0]+r8[x+0]+r0[x+8]+r8[x+8])|0;u=(u+Math.imul(c,a14))|0;v=(v+Math.imul(c,b14))|0;
  a[x]=u;b[x]=v;
 }
}
function rgb(v,t,r){return sat(sat(v)+(t>r?1:0)-(t< -r?1:0))}
function surface(s,p,y){
 const cur=s.labels[y&3],top=s.labels[(y+3)&3],btm=s.labels[(y+1)&3];
 const ma=s.ma,mb=s.mb,q=s.params,th=s.threshold,out=s.out,h=s.height;
 const h0=s.row[0],g0=s.row[1],r0=s.row[2],b0=s.row[3],vh=s.row[4],vg=s.row[5],y0=y*W;
 for(let x=0;x<W;x++){
  const t=cur[x],z=t&3,c=t+((((t^cur[(x-1)&M])|(t^cur[(x+1)&M])|(t^top[x])|(t^btm[x]))&3)?8:0);
  let m=clip((ma[x]+64)>>7),f=clip((mb[x]+64)>>7);
  m=clip(m+(((Math.abs(m)-44)*q[288+c]+32)>>6));
  f=clip(f+(((Math.abs(f)-44)*q[462+z]+32)>>6));
  const base=h0[x],ch=m*q[176+c]+f*q[192+c],cy=m*q[208+c]+f*q[224+c];
  const v=Math.min(4095,Math.max(0,(base+q[112+c])*16+((ch*vh[x]+128)>>8)));
  const gm=g0[x]+(((base-128)*q[56]+32)>>6)+q[128+c],gf=(cy*vg[x]+2048)>>12;
  const g=gm+gf+(((gm-p[471+z])*q[106+z]+128)>>8)+((gf*q[109+z]+128)>>8),lum=sat(g)-p[471+z];
  const a=(q[465+z]*lum+32)>>6,b=(q[468+z]*lum+32)>>6;
  const n=y0+x;
  let r=Math.imul(n^(n>>>11),0x9e3779b1)&(N-1);r^=r>>>11;
  h[n]=v*16;
  out[2*N+n]=rgb(g+r0[x]-128+q[144+c]+a,th[z],r);
  out[3*N+n]=rgb(g,th[3+z],r);
  out[4*N+n]=rgb(g+b0[x]-128+q[160+c]+b,th[6+z],r);
  out[9*N+n]=p[478]?c:sat(p[240+c]+(p[476]===2?((v-2048)*q[256+c]+(v-16*(base+q[112+c]))*q[272+c]+512)>>10:(((v>>4)-128)*q[256+c]+32)>>6));
 }
}
function products(s,p){
 const seed=u32(p,48);
 for(let y=-4;y<4;y++)noiseRow(s.ring[y&15],seed,y,p[474]);
 expand(s,M,s.labels[3]);expand(s,0,s.labels[0]);
 for(let y=0;y<W;y++){
  noiseRow(s.ring[(y+4)&15],seed,y+4,p[474]);
  expand(s,(y+1)&M,s.labels[(y+1)&3]);macroRow(s,p,y);orbit(s,p,y);surface(s,p,y);
 }
}
function mx(a,b){let d=(a-b)|0;return (a-(d&(d>>31)))|0}
function respond(s,p){
 let z=32512;
 for(let i=0;i<8192;i++){
  while((2*z-1)*(2*z-1)*(65536+i*128)>4*8323072*8323072)--z;
  s.inv[i]=z;
 }
 const co=s.co,h=s.height,out=s.out,top=s.av,sx=le(p,52),sy=le(p,54);
 for(let i=0;i<21;i++)co[i]=le(p,64+2*i)<<16>>16;
 for(let y=0;y<W;y++){
  const o=y*W,up=((y-1)&M)*W,dn=((y+1)&M)*W;
  for(let x=0;x<W;x++){
   const j=o+x,xm=(x-1)&M,xp=(x+1)&M,w=p[477],rad=p[478];
   let a0=h[o+xm]-h[o+xp],b0=h[dn+x]-h[up+x];
   if(w){
    const ax=h[o+((x-2)&M)]-h[o+((x+2)&M)]+h[up+xm]-h[up+xp]+h[dn+xm]-h[dn+xp]-4*a0;
    const by=h[((y+2)&M)*W+x]-h[((y-2)&M)*W+x]+h[dn+xm]-h[up+xm]+h[dn+xp]-h[up+xp]-4*b0;
    a0+=(ax*w+32)>>6;b0+=(by*w+32)>>6;
   }
   if(rad){
    const tag=out[9*N+j],q=s.params;
    const avg=(h[o+((x-rad)&M)]+h[o+((x+rad)&M)]+h[((y-rad)&M)*W+x]+h[((y+rad)&M)*W+x])>>2;
    out[9*N+j]=sat(p[240+tag]+(((h[j]-32768)*q[256+tag]+(h[j]-avg)*q[272+tag]+8192)>>14));
   }
   const dx=(a0*sx+32768)>>16;
   const dy=(b0*sy+32768)>>16;
   const iz=s.inv[(dx*dx+dy*dy+64)>>7];
   out[5*N+j]=128+((dx*iz)>>16);out[6*N+j]=128+((dy*iz)>>16);out[7*N+j]=128+(iz>>8);
   const v=h[j]>>4;
   top[x]=8192+4096*co[0]+v*co[1]+((v*v)>>12)*co[2];
  }
  for(let r=0;r<6;r++){
   let step=1<<r,u=((y-step)&M)*W,d=((y+step)&M)*W;
   const k=co[3+3*r],ka=co[4+3*r],kb=co[5+3*r];
   for(let x=0;x<W;x++){
    const v=h[o+x]>>4;
    const a=(h[u+x]>>4)-v,b=(h[d+x]>>4)-v,l=(h[o+((x-step)&M)]>>4)-v,t=(h[o+((x+step)&M)]>>4)-v;
    let pos=(a&~(a>>31))+(b&~(b>>31))+(l&~(l>>31))+(t&~(t>>31));
    let m=mx(mx(a,b),mx(l,t));
    top[x]=(top[x]+Math.imul((a+b+l+t)|0,k)+Math.imul(pos,ka)+Math.imul(m&~(m>>31),kb))|0;
   }
  }
  for(let x=0;x<W;x++)out[8*N+o+x]=sat(top[x]>>14);
 }
}
function list(n,make){return Array.from({length:n},(_,i)=>make(i))}
function reserve(p,meta,count=N){
 let bytes=0;
 const mem=(type,n)=>{const x=new type(n);bytes+=x.byteLength;return x};
 const U=n=>mem(Uint8Array,n),S=n=>mem(Int16Array,n),T=n=>mem(Int32Array,n);
 const out=new Uint8Array(10*count),height=new Uint16Array(out.buffer,0,count);
 height[0]=1;bad(out[0]===1,'little-endian engine required');
 const a={planes:list(7,i=>U(i===6?u32(p,44):meta.dims[i]**2)),tab:mem(Uint32Array,4096),states:mem(Uint32Array,4),at:T(W+1),ptrs:new Array(6),
  zoom:list(2,()=>list(8,()=>U(W))),lr:list(6,()=>[U(W),U(W)]),row:list(6,()=>U(W)),ring:list(16,()=>S(W+8)),labels:list(4,()=>U(W)),buf:S(W+8),ma:T(W),mb:T(W),
  inv:T(8192),av:T(W),co:S(21),threshold:T(9),params:new Int8Array(p.buffer,p.byteOffset,512),out,height};
 for(let i=0;i<9;i++)a.threshold[i]=signed(p,340+3*i);
 a.bytes=bytes;bad(bytes<=4000000,'working set');return a;
}
function decode(p,s){
 const meta=head(p);s=s||reserve(p,meta);
 bad(s.params.buffer===p.buffer&&s.params.byteOffset===p.byteOffset,'different input');
 unpack(p,meta,s);products(s,p);respond(s,p);
 return s;
}
function checks(s,p,mask){
 const a=new Float64Array(9);
 const row=s.labels[0];
 for(let y=0;y<W;y++){
  expand(s,y,row);if(mask)mask.set(row,y*W);
  for(let x=0;x<W;x++){
   let j=y*W+x,i=row[x]&3;
   a[i]+=s.out[2*N+j];a[3+i]+=s.out[3*N+j];a[6+i]+=s.out[4*N+j];
  }
 }
 if(!p[479])for(let i=0;i<9;i++)bad(a[i]===u32(p,304+4*i),'color sum');
 return Array.from(a);
}
async function open(p){
 const meta=await verify(p),state=decode(p,reserve(p,meta)),lock=new Uint8Array(N);
 checks(state,p,lock);
 bad(await digest(lock)===meta.lock,'lock');
 if(!p[479])return state.out;
 const out=new Uint8Array(7*N);
 out.set(state.out.subarray(0,2*N));out.set(state.out.subarray(5*N),2*N);return out;
}
return {open,directory};
})(globalThis);

/* Reference ha_map_v1 / ANS12x4 / h6q14. CPU JavaScript. No imports. */
const Aperture=(() => {
'use strict';
const check=(v,msg)=>{if(!v)throw new Error(msg);};
const int=(n,a,b)=>Number.isInteger(n)&&n>=a&&n<=b;
const hex=b=>{let s='';for(let i=0;i<b.length;i++)s+=b[i].toString(16).padStart(2,'0');return s;};
const shaNative=async b=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)));
const sha=shaNative;

const keys='ao_bits ao_sha256 encoding h h_bits height_sha256 kernel lut offset_m planes profile res_bits scale_m schema seam units w weights';
async function directory(a,total=a.length){
 check(a instanceof Uint8Array && a.length>=80 && hex(a.subarray(0,8))==='41324841010d0a1a','文件签名');
 const dv=new DataView(a.buffer,a.byteOffset,80);
 const n=dv.getUint32(8,true),z=dv.getUint32(12,true),p=n+80;
 check(n>0&&n<=8192&&p<=a.length&&z>0&&z<=136000000&&p+z===total,'长度');
 const hb=a.subarray(80,p);
 check(await sha(hb)===hex(a.subarray(16,48)),'目录校验');
 check(hb[0]!==0xef,'目录不能使用字节序标记');
 const txt=new TextDecoder('utf-8',{fatal:true}).decode(hb);
 const d=JSON.parse(txt);
 // JSON.parse conflates 64, 64.0 and 6.4e1. Keep the same integer grammar as Rust.
 // The only real-valued fields are the two top-level metric calibration fields.
 let key='';
 for(const tok of txt.matchAll(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)){
  const lexical=tok[0];
  if (lexical[0]==='"')key=JSON.parse(lexical);
  else if(key!=='scale_m'&&key!=='offset_m')check(lexical!=='-0'&&!/[.eE]/.test(lexical),'必须按十进制整数编码');
 }
 check(d&&Object.keys(d).sort().join(' ')===keys&&txt.split(':').length===19,'目录字段');
 const {profile,h_bits:dH,ao_bits:dA,res_bits:t,w,h,weights:c,planes,lut}=d;
 check(d.schema==='ha_map_v1'&&d.units==='m'&&d.encoding==='ans12x4'&&d.kernel==='h6q14'&&d.seam==='repeat','版本');
 check(int(w,64,4096)&&int(h,64,4096)&&[8,16].includes(dH)&&[8,16].includes(dA),'画幅');
 check((d.scale_m===null&&d.offset_m===null)||([d.scale_m,d.offset_m].every(e=>Number.isFinite(e)&&Math.abs(e)<=100)&&d.scale_m>0),'标定');
 for(const v of [d.height_sha256,d.ao_sha256])check(typeof v==='string'&&/^[0-9a-f]{64}$/.test(v),'摘要');
 check(Array.isArray(c)&&c.length===21&&c.every(v=>int(v,-32768,32767))&&c.reduce((a,b)=>a+Math.abs(b),0)<=120000,'预测器');
 check(Array.isArray(lut)&&int(t,1,16),'残差');
 if(profile==='APX')check(t===dA&&!lut.length,'归档');
 else{
  check((profile==='HA16'&&dH===8&&[4,5].includes(t))||(profile==='HRA'&&t>=5&&t<=8),'精度');
  check(lut.length>0&&lut.length<=(1<<t)&&lut.includes(0)&&lut.every((v,i)=>int(v,1-(1<<dA),(1<<dA)-1)&&(!i||v>lut[i-1])),'量化表');
 }
 let sum=0;
 check(Array.isArray(planes)&&planes.length===2,'通道');
 for(let i=0;i<2;i++){
  const r=planes[i];
  check(Array.isArray(r)&&r.length===1+Math.ceil((i?t:dH)/8)&&int(r[0],0,5),'通道信息');
  for(let j=1;j<r.length;j++){check(int(r[j],528,2*w*h+528),'子流');sum+=r[j];}
 }
 check(sum===z,'主体长度');
 return {doc:d,start:p,body:hex(a.subarray(48,80))};
}
function decode8(src,p,n,out,shift,table){
 const end=p+n;
 let cur=0;
 for(let i=0;i<256;i++){
  const f=src[p++]|(src[p++]<<8);check(f<=4096-cur,'频率');
  for(let j=0;j<f;j++)table[cur++]=i|((f-1)<<8)|(j<<20);
 }
 check(cur===4096,'频率总和');
 const x=new Uint32Array(4),L=1<<23;
 for(let j=0;j<4;j++){
  const s=(src[p]|(src[p+1]<<8)|(src[p+2]<<16)|(src[p+3]<<24))>>>0;
  check(s>=L&&s<2147483648,'初态');x[j]=s;p+=4;
 }
 for(let i=0;i<out.length;i++){
  const v=x[i&3],q=table[v&4095];
  let state=Math.imul(((q>>>8)&4095)+1,v>>>12)+(q>>>20);
  while(state<L){if(p>=end)throw Error('字节不足');state=(state<<8)|src[p++];}
  out[i]=(shift?out[i]:0)|((q&255)<<shift);x[i&3]=state;
 }
 check(p===end&&x.every(s=>s===L),'终态');return p;
}
function plane(a,p,out,w,bits,desc,tab){
 for(let j=1;j<desc.length;j++)p=decode8(a,p,desc[j],out,(j-1)*8,tab);
 const mode=desc[0],mask=(1<<bits)-1;
 for(let row=0;row<out.length;row+=w){
  let left=0,diag=0;
  for(let i=row;i<row+w;i++){
   const q=out[i];if(q>mask)throw Error('无效位值');
   if(!mode)continue;
   const u=row?out[i-w]:0;
   let v=left+u-diag;
   if(mode===2)v=Math.min(Math.max(left,u),Math.max(Math.min(left,u),v));
   else if(mode===3)v=u;
   else if(mode===4)v=left;
   else if(mode===5)v=(left+u+1)>>1;
   left=(v+((q>>1)^-(q&1)))&mask;out[i]=left;diag=u;
  }
 }
 return p;
}
function reconstruct(d,H,A){
 const {w,h,ao_bits:a,h_bits:b}=d,sh=b-8,mask=(1<<a)-1,unit=a===16?257:1;
 const coeff=new Int16Array(d.weights),lut=new Int32Array(d.lut),loo=d.profile==='APX';
 const scratch=new Int32Array(64*64);
 for(let by=0;by<h;by+=64)for(let bx=0;bx<w;bx+=64){
  const m=Math.min(64,w-bx),n=Math.min(64,h-by);
  for(let j=0;j<n;j++){
   const z=(by+j)*w+bx;
   for(let x=0;x<m;x++){
    const v=(H[z+x]<<4)>>sh;
    scratch[j*64+x]=8192+4096*coeff[0]+v*coeff[1]+((v*v)>>12)*coeff[2];
   }
  }
  for(let r=0;r<6;r++){
   const k=1<<r,cf=coeff[3+3*r],cp=coeff[4+3*r],cm=coeff[5+3*r];
   const interior=bx>=k&&bx+m+k<=w;
   for(let j=0;j<n;j++){
    const y=by+j,z=y*w+bx,up=(y<k?y-k+h:y-k)*w+bx,down=(y+k>=h?y+k-h:y+k)*w+bx;
    for(let x=0;x<m;x++){
     const at=z+x,xx=bx+x,v=(H[at]<<4)>>sh;
     const u=((H[up+x]<<4)>>sh)-v,l=((H[interior||xx>=k?at-k:at-k+w]<<4)>>sh)-v;
     const o=((H[down+x]<<4)>>sh)-v,t=((H[interior||xx+k<w?at+k:at+k-w]<<4)>>sh)-v;
     scratch[j*64+x]+=cf*(u+l+o+t)+cp*(Math.max(0,l)+Math.max(0,t)+Math.max(0,u)+Math.max(0,o))+cm*Math.max(0,u,l,o,t);
    }
   }
  }
  for(let j=0;j<n;j++){
   const z=(by+j)*w+bx;
   for(let x=0;x<m;x++){
    const pred=Math.min(255,Math.max(0,scratch[j*64+x]>>14))*unit;
    const ix=A[z+x];
    if(loo)A[z+x]=(pred+((ix>>1)^-(ix&1)))&mask;
    else{
     if(ix>=lut.length)throw Error('越界编码');
     A[z+x]=Math.min(mask,Math.max(0,pred+lut[ix]));
    }
   }
  }
 }
}
async function decode(src,surface=null,engine='webcrypto'){
 check(engine==='webcrypto','摘要模式');
 const digest=shaNative;
 const now=()=>performance.now(),t=now();
 const {doc:d,start,body}=await directory(src);
 check(await digest(src.subarray(start))===body,'载荷校验');
 check(new Uint8Array(Uint16Array.of(1).buffer)[0]===1,'字节序');
 const {w,h}=d,n=w*h;
 if(!surface)surface=new Uint16Array(n*2);
 check(surface instanceof Uint16Array&&surface.length===n*2&&surface.buffer!==src.buffer,'输出缓冲');
 const H=surface.subarray(0,n),A=surface.subarray(n),tab=new Uint32Array(4096),t1=now();
 let p=plane(src,start,H,w,d.h_bits,d.planes[0],tab);
 p=plane(src,p,A,w,d.res_bits,d.planes[1],tab);check(p===src.length,'尾部');
 const t2=now();reconstruct(d,H,A);const t3=now();
 check(await digest(H)===d.height_sha256&&await digest(A)===d.ao_sha256,'像素校验');
 return {doc:d,height:H,ao:A,ms:{full:now()-t,validate:t1-t,ans:t2-t1,reconstruct:t3-t2,hash:now()-t3}};
}
return {decode,directory};
})();


const Ownership=(()=>{
const Q=268435456,H=536870912,T=H+Q,TOP=1073741823
const need=(ok,why)=>{if(!ok)throw new RangeError(why)}
const init=(w,h,k)=>{
  need(Number.isInteger(w)&&Number.isInteger(h)&&w>0&&h>0&&Math.max(w,h)<=8192&&w*h<=16777216,'dimensions')
  need(Number.isInteger(k)&&k>=0&&k<=60,'class bound')
}
function transform(src,w,h,k,mode) {
  init(w,h,k)
  need(mode===0||mode===1||mode===2,'context model')
  const row=w+8, plane=new Uint8Array((h+3)*row)
  // Separate counters avoid spending one full symbol on every never-observed edge.
  const ones=new Uint16Array(65536),all=new Uint16Array(65536)
  const buf=src
  let pos=10, byte=0,bits=0,low=0,high=TOP,code=0
  function read() {
    if(!bits) {
      need(pos<buf.length,'premature end')
      byte=buf[pos++];bits=8
    }
    return (byte>>--bits)&1
  }
  for(let i=0;i<30;i++)code=code*2+read()
  function bit(ctx) {
    const s=ones[ctx], n=all[ctx]
    // Half a sample of symmetric prior. Interval arithmetic fits exactly in a JS number.
    const range=high-low+1
    const cut=low+Math.floor(range*(2*(n-s)+1)/(2*n+2))
    const v=+(code>=cut)
    if(v)low=cut
    else high=cut-1
    if(n>=16382){all[ctx]=(n>>1)+1;ones[ctx]=(s>>1)+v}
    else {all[ctx]=n+1;ones[ctx]=s+v}
    for(;;){
      let off=0
      if(high<H){}
      else if(low>=H){off=H;}
      else if(low>=Q&&high<T){off=Q;}
      else break
      low=(low-off)*2;high=(high-off)*2+1
      code=(code-off)*2+read()
    }
    return v
  }
  const out=new Uint8Array(w*h)
  let z=0,prev=1
  const nb=k<=2?0:32-Math.clz32(k-2)
  for(let y=0;y<h;y++) {
    let p=(y+3)*row+4
    let a=0,b=0,c=0
    for(let i=-3;i<3;i++){
      b=(b<<1)|+(plane[p-row+i]!==0)
      c=(c<<1)|+(plane[p-row-row+i]!==0)
    }
    for(let x=0;x<w;x++,p++,z++) {
      b=((b<<1)|+(plane[p-row+3]!==0))&127
      c=((c<<1)|+(plane[p-row-row+3]!==0))&127
      const ctx=mode===0 ? (a&3)|((b&62)<<1)|((c&28)<<5)
        :mode===1 ? (a&7)|(b<<3)|((c&28)<<8)
        : (a&3)|((b&62)<<1)|((c&62)<<6)|((+(plane[p-3*row]!==0))<<12)
      let obj=0;const hit=bit(ctx)
      a=(a<<1)|hit
      if(!hit)continue
      if(k===0)throw new RangeError('nonempty zero-class packet')
      if(k===1)obj=1
      else {
        const l=plane[p-1],u=plane[p-row],ul=plane[p-row-1],ur=plane[p-row+1]
        const guess=(l===ul&&u?u:l)||u||ur||ul||prev
        const idx=8192+(+(l>0))+(+(u>0)<<1)+(+(ul>0)<<2)+(+(ur>0)<<3)
          +(+(l===u)<<4)+(+(l===ul)<<5)+(+(u===ur)<<6)+(+(prev===guess)<<7)
        if(!bit(idx))obj=guess
        else {
          let node=1
          for(let j=nb-1;j>=0;j--)node=node*2+bit(8704+guess*64+node)
          const q=node-(1<<nb)+1
          obj=q+(q>=guess)
          if(obj>k)throw new RangeError('ID mismatch')
        }
      }
      plane[p]=prev=obj
      out[z]=obj
    }
  }
  // Four trailing zero bytes make the 30-bit lookahead deterministic.
  need(buf.length===pos+Number(bits<4),'extra bytes')
  return out
}
function unpackRegion(bytes,w,h,k) {
  init(w,h,k)
  need(bytes instanceof Uint8Array&&bytes.length>=11&&bytes.length<=w*h*2+65536,'packet bounds')
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  need(view.getUint32(0)===0x41325131&&view.getUint16(4,true)===w&&view.getUint16(6,true)===h&&bytes[8]===k,'wrong packet')
  if(bytes[9]===3){
    need(bytes.length===11&&bytes[10]<=k,'constant')
    return new Uint8Array(w*h).fill(bytes[10])
  }
  need(bytes.length>=15&&view.getUint32(bytes.length-4)===0,'end padding')
  return transform(bytes,w,h,k,bytes[9])
}
return unpackRegion;
})();

export {Mosaic,Aperture,Ownership};
