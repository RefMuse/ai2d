/* HA v1 fixed-point ambient visibility predictor. No height writes, no float or allocator.
   H input native code units; AO predictions use 8-bit radiometry even in 16-bit archives. */
#include <stdint.h>
#include <stdlib.h>
#ifdef _WIN32
#define API __declspec(dllexport)
#define INLINE __forceinline
#else
#define API __attribute__((visibility("default")))
#define INLINE inline __attribute__((always_inline))
#endif
#ifndef NO_SIMD
#include <immintrin.h>
#endif
enum { CO=21, HALO=32, B=64 };
static INLINE int maxi(int a,int b){return a>b?a:b;}
static INLINE int mini(int a,int b){return a<b?a:b;}
static INLINE int wrap(int x,int w){return x<0?x+w:x>=w?x-w:x;}
static INLINE int h12(const uint16_t *h,int shift,int i){return shift==16?(h[i]>>8)<<4:(h[i]<<4)>>shift;}
static INLINE void sample(const uint16_t*h,int w,int ht,int x,int y,int shift,int16_t*out){
 int center=h12(h,shift,y*w+x);
 out[0]=4096;out[1]=center;out[2]=center*center>>12;
 for(int r=0;r<6;r++){
  int k=1<<r;
  int u=h12(h,shift,wrap(y-k,ht)*w+x)-center,d=h12(h,shift,wrap(y+k,ht)*w+x)-center;
  int l=h12(h,shift,y*w+wrap(x-k,w))-center,t=h12(h,shift,y*w+wrap(x+k,w))-center;
  out[3+3*r]=u+d+l+t;
  out[4+3*r]=maxi(0,u)+maxi(0,d)+maxi(0,l)+maxi(0,t);
  out[5+3*r]=maxi(0,maxi(maxi(u,d),maxi(l,t)));
 }
}
static INLINE int valid(const uint16_t*h,int w,int ht,int depth){
 return h&&w>=64&&ht>=64&&w<=4096&&ht<=4096&&(depth==8||depth==16);
}
static INLINE int predict_at(const uint16_t*h,int w,int ht,int x,int y,int sh,const int16_t*c){
 int16_t f[CO];sample(h,w,ht,x,y,sh,f);
 int v=8192;
 for(int k=0;k<CO;k++)v+=(int)f[k]*c[k];
 return mini(255,maxi(0,v>>14));
}
#ifndef NO_SIMD
static INLINE __m256i unpack_h(const uint16_t*p,int sh){
 __m256i n=_mm256_loadu_si256((const __m256i*)p);
 if(sh==16)return _mm256_slli_epi16(_mm256_srli_epi16(n,8),4);
 return sh?_mm256_srli_epi16(n,4):_mm256_slli_epi16(n,4);
}
typedef struct{__m256i a,b;} Sum;
static INLINE void madd(Sum*s,__m256i x,__m256i y,int p,int q){
 __m256i co=_mm256_set1_epi32((int)(((unsigned)q<<16)|(uint16_t)p));
 s->a=_mm256_add_epi32(s->a,_mm256_madd_epi16(_mm256_unpacklo_epi16(x,y),co));
 s->b=_mm256_add_epi32(s->b,_mm256_madd_epi16(_mm256_unpackhi_epi16(x,y),co));
}
static INLINE void predict16_line(const uint16_t*ptr,int w,int ht,int x,int y,int sh,const int16_t*c,uint16_t*out,const uint16_t*base){
 __m256i z=_mm256_setzero_si256(),v=unpack_h(base,sh);
 __m256i sq=_mm256_or_si256(_mm256_srli_epi16(_mm256_mullo_epi16(v,v),12),_mm256_slli_epi16(_mm256_mulhi_epu16(v,v),4));
 Sum s;s.a=s.b=_mm256_set1_epi32(8192+4096*c[0]);
 madd(&s,v,sq,c[1],c[2]);
 __m256i last=z;
 for(int r=0;r<6;r++){
  int k=1<<r;
  __m256i u=_mm256_sub_epi16(unpack_h(ptr+wrap(y-k,ht)*w+x,sh),v);
  __m256i d=_mm256_sub_epi16(unpack_h(ptr+wrap(y+k,ht)*w+x,sh),v);
  __m256i l=_mm256_sub_epi16(unpack_h(base-k,sh),v);
  __m256i t=_mm256_sub_epi16(unpack_h(base+k,sh),v);
  __m256i lap=_mm256_add_epi16(_mm256_add_epi16(u,d),_mm256_add_epi16(l,t));
  u=_mm256_max_epi16(u,z);d=_mm256_max_epi16(d,z);l=_mm256_max_epi16(l,z);t=_mm256_max_epi16(t,z);
  __m256i pos=_mm256_add_epi16(_mm256_add_epi16(u,d),_mm256_add_epi16(l,t));
  __m256i mx=_mm256_max_epi16(_mm256_max_epi16(u,d),_mm256_max_epi16(l,t));
  madd(&s,lap,pos,c[3+3*r],c[4+3*r]);
  if(r&1)madd(&s,last,mx,c[5+3*(r-1)],c[5+3*r]);
  else last=mx;
 }
 __m256i a=_mm256_packs_epi32(_mm256_srai_epi32(s.a,14),_mm256_srai_epi32(s.b,14));
 a=_mm256_min_epi16(_mm256_set1_epi16(255),_mm256_max_epi16(a,z));
 _mm256_storeu_si256((__m256i*)out,a);
}
#endif

