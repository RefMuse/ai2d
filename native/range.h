/* Derived from our HA research, 8-bit only. static four-lane rANS, unsigned LE. No allocation or mutable globals.
   One 16 KiB lookup table. Sign-folded median, gradient, vertical or left predictor. */
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#ifndef NO_SIMD
#include <immintrin.h>
#endif
#if defined(_WIN32)
#define API __declspec(dllexport)
#define INL __forceinline
#else
#define API __attribute__((visibility("default")))
#define INL inline __attribute__((always_inline))
#endif
enum { BITS=12, NS=4096, L=1<<23, HEAD=528 };
static INL uint32_t read32(const uint8_t*b){
 return (uint32_t)b[0]|((uint32_t)b[1]<<8)|((uint32_t)b[2]<<16)|((uint32_t)b[3]<<24);
}
API int decode8(const uint8_t*src,int bytes,uint8_t*out,int n,int shift,uint32_t*tab){
 if(!out||!src||!tab||bytes<HEAD||n<1||n>16777216||bytes>2*n+HEAD||shift!=0)return 0;
 uint32_t x[4];int pos=0;
 for(int i=0;i<256;i++){
  int f=src[2*i]|(src[2*i+1]<<8);
  if(f>NS-pos)return 0;
  for(int k=0;k<f;k++)tab[pos++]=(uint32_t)i|((uint32_t)(f-1)<<8)|((uint32_t)k<<20);
 }
 if(pos!=NS)return 0;
 for(int i=0;i<4;i++){x[i]=read32(src+512+4*i);if(x[i]<L||x[i]>=0x80000000u)return 0;}
 const uint8_t*p=src+HEAD,*end=src+bytes;
 int i=0;
#ifndef NO_SIMD
 for(;i+4<=n&&end-p>=8;i+=4){
  unsigned syms[4],vals[4];
  for(int j=0;j<4;j++){
   uint32_t v=x[j],e=tab[v&4095u];
   vals[j]=(((e>>8)&4095u)+1u)*(v>>12)+(e>>20);
   syms[j]=e&255;
  }
  for(int j=0;j<4;j++){
   uint32_t v=vals[j],cnt=(v<L)+(v<(L>>8));
   uint32_t word=((unsigned)p[0]<<8)|p[1];
   x[j]=(v<<(cnt*8))|(word>>(16-cnt*8));p+=cnt;
   out[i+j]=(uint16_t)((shift?out[i+j]:0)|(syms[j]<<shift));
  }
 }
#endif
 for(;i<n;i++){
  uint32_t v=x[i&3],e=tab[v&4095u];
  v=(((e>>8)&4095u)+1u)*(v>>12)+(e>>20);
  while(v<L){
   if(p==end)return 0;
   v=(v<<8)|*p++;
  }
  x[i&3]=v;
  out[i]=(uint16_t)((shift?out[i]:0)|((e&255)<<shift));
 }
 return p==end&&x[0]==L&&x[1]==L&&x[2]==L&&x[3]==L;
}
