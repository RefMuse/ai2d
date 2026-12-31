// Exact linear grayscale G16 export. Canvas pixels are never used as export bytes.
import {join,utf,need} from './common.mjs';
const crcTable=Uint32Array.from({length:256},(_,i)=>{
 let c=i;for(let j=0;j<8;j++)c=c&1?(c>>>1)^0xedb88320:c>>>1;
 return c>>>0;
});
function big(n){
 const v=new Uint8Array(4);new DataView(v.buffer).setUint32(0,n);return v;
}
function chunk(tag,data){
 const b=join(utf(tag),data);
 let crc=0xffffffff;
 for(const u of b)crc=crcTable[(crc^u)&255]^(crc>>>8);
 return join(big(data.length),b,big((crc^0xffffffff)>>>0));
}
export async function png(plane){
 const {w,h,components:c,bits,data}=plane;
 need(data.length===w*h*c&&[1,3,4].includes(c)&&[8,16].includes(bits),'PNG layout');
 const row=1+w*c*bits/8;
 const pixels=new Uint8Array(h*row);
 for(let i=0;i<h;i++){
  const src=data.subarray(i*w*c,(i+1)*w*c);
  if(bits===8)pixels.set(src,i*row+1);
  else for(let j=0;j<src.length;j++){
   pixels[i*row+1+2*j]=src[j]>>>8;pixels[i*row+2+2*j]=src[j]&255;
  }
 }
 const src=new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'));
 const zipped=new Uint8Array(await new Response(src).arrayBuffer());
 const info=join(big(w),big(h),Uint8Array.of(bits,c===4?6:c===3?2:0,0,0,0));
 return join(Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',info),chunk('IDAT',zipped),chunk('IEND',new Uint8Array()));
}

