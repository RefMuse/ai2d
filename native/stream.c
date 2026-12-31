/* A2HA static four-lane rANS, unsigned LE. No allocation or mutable globals.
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
static INL int min2(int x,int y){return x<y?x:y;}
static INL int max2(int x,int y){return x>y?x:y;}
static INL int med(int a,int b,int c){
 return c>=max2(a,b)?min2(a,b):c<=min2(a,b)?max2(a,b):a+b-c;
}
static INL int pred(const uint16_t*s,int x,int y,int w,int mode){
 int a=x?s[-1]:0,b=y?s[-w]:0,c=x&&y?s[-w-1]:0;
 switch(mode){
  case 1:return a+b-c;
  case 2:return med(a,b,c);
  case 3:return b;
  case 4:return a;
  case 5:return (a+b+1)>>1;
  default:return 0;
 }
}
static INL int ok(int w,int h,int depth){
 return w>=64&&h>=64&&w<=4096&&h<=4096&&depth>=1&&depth<=16;
}
API int unfilter(uint16_t*out,int w,int h,int depth,int mode){
 if(!out||!ok(w,h,depth)||mode<0||mode>5)return 0;
 int mask=(1<<depth)-1;
 if(mode==0){
  if(depth<16)for(int i=0;i<w*h;i++)if(out[i]>mask)return 0;
  return 1;
 }
#ifndef NO_SIMD
 if(mode==1||mode==3||mode==4){
  __m256i mask16=_mm256_set1_epi16((short)mask),zero=_mm256_setzero_si256(),one=_mm256_set1_epi16(1);
  __m256i invalid=zero;
  for(int y=0;y<h;y++){
   uint16_t*p=out+y*w;
   int x=0;
   for(;x+16<=w;x+=16){
    __m256i t=_mm256_loadu_si256((const __m256i*)(p+x));
    invalid=_mm256_or_si256(invalid,_mm256_andnot_si256(mask16,t));
    __m256i v=_mm256_xor_si256(_mm256_srli_epi16(t,1),_mm256_sub_epi16(zero,_mm256_and_si256(t,one)));
    if(mode!=3){
     v=_mm256_add_epi16(v,_mm256_slli_si256(v,2));
     v=_mm256_add_epi16(v,_mm256_slli_si256(v,4));
     v=_mm256_add_epi16(v,_mm256_slli_si256(v,8));
     __m256i c=_mm256_permute2x128_si256(v,v,8);
     c=_mm256_shufflehi_epi16(c,255);
     c=_mm256_unpackhi_epi64(c,c);
     v=_mm256_add_epi16(v,c);
     int seed=x?p[x-1]-(mode==1&&y?p[x-1-w]:0):0;
     v=_mm256_add_epi16(v,_mm256_set1_epi16((short)seed));
    }
    if(mode!=4&&y)v=_mm256_add_epi16(v,_mm256_loadu_si256((const __m256i*)(p+x-w)));
    _mm256_storeu_si256((__m256i*)(p+x),_mm256_and_si256(v,mask16));
   }
   for(;x<w;x++){
    int t=p[x];if(t>mask)return 0;
    p[x]=(uint16_t)((pred(p+x,x,y,w,mode)+((t>>1)^-(t&1)))&mask);
   }
  }
  return _mm256_testz_si256(invalid,invalid)!=0;
 }
 if(mode==2){
  for(int y=0;y<h;y++){
   uint16_t*p=out+y*w;
   int a=0,c=0;
   for(int x=0;x<w;x++){
    int t=p[x],b=y?p[x-w]:0;if(t>mask)return 0;
    int k=a+b-min2(c,max2(a,b));
    k=min2(max2(a,b),k);
    a=(k+((t>>1)^-(t&1)))&mask;
    p[x]=(uint16_t)a;c=b;
   }
  }
  return 1;
 }
#endif
 for(int y=0;y<h;y++)for(int x=0;x<w;x++){
  int i=y*w+x,q=out[i];
  if(q>mask)return 0;
  int v=(q>>1)^-(q&1);
  out[i]=(uint16_t)((v+pred(out+i,x,y,w,mode))&mask);
 }
 return 1;
}
static INL uint32_t read32(const uint8_t*b){
 return (uint32_t)b[0]|((uint32_t)b[1]<<8)|((uint32_t)b[2]<<16)|((uint32_t)b[3]<<24);
}
API int decode8(const uint8_t*src,int bytes,uint16_t*out,int n,int shift,uint32_t*tab){
 if(!out||!src||!tab||bytes<HEAD||n<1||n>16777216||bytes>2*n+HEAD||(shift!=0&&shift!=8))return 0;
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

