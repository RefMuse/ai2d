/* A2Q1 bounded semantic ownership decoder. Output rows start at the top left. */
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#if defined(_WIN32)
#define API __declspec(dllexport)
#else
#define API __attribute__((visibility("default")))
#endif
typedef uint32_t U;
typedef uint8_t B;
enum { Q = 1u<<28, H=2*Q, T=3*Q, TOP=4*Q-1 };
typedef struct {
 const B *src;
 U size,pos,bits,lo,hi,code,error;
 uint16_t ones[16384],all[16384];
} Reader;
static U next(Reader*r) {
 if(!r->bits){
  if(r->pos==r->size){r->error=1;return 0;}
  r->bits=8;r->pos++;
 }
 return (r->src[r->pos-1]>>--r->bits)&1;
}
static U symbol(Reader*r,U ctx) {
 U n=r->all[ctx],s=r->ones[ctx];
 U cut=r->lo+(U)((uint64_t)(r->hi-r->lo+1)*(2*(n-s)+1)/(2*n+2));
 U b=r->code>=cut;
 if(b)r->lo=cut;else r->hi=cut-1;
 if(n>=16382){n>>=1;s>>=1;}
 r->ones[ctx]=(uint16_t)(s+b);r->all[ctx]=(uint16_t)(n+1);
 for(;;){
  U shift;
  if(r->hi<H)shift=0;
  else if(r->lo>=H)shift=H;
  else if(r->lo>=Q && r->hi<T)shift=Q;
  else break;
  r->lo=(r->lo-shift)*2;
  r->hi=(r->hi-shift)*2+1;
  r->code=(r->code-shift)*2+next(r);
 }
 return b;
}
static U at(const B*dst,int w,int x,int y){
 return x<0 || x>=w || y<0 ? 0: dst[y*w+x];
}
static U decode(Reader*r,int w,int h,U k,U mode,B*dst){
 U prev=1,nb=0;
 if(k>2)for(U t=k-2;t;t>>=1)nb++;
 r->hi=TOP;r->pos=10;
 for(int i=0;i<30;i++)r->code=2*r->code+next(r);
 for(int y=0;y<h;y++){
  U a=0,b=0,c=0;
  for(int j=-3;j<=2;j++){
   b=(b<<1)|(at(dst,w,j,y-1)!=0);
   c=(c<<1)|(at(dst,w,j,y-2)!=0);
  }
  for(int x=0;x<w;x++){
   b=((b<<1)|(at(dst,w,x+3,y-1)!=0))&127;
   c=((c<<1)|(at(dst,w,x+3,y-2)!=0))&127;
   U ctx=mode==0 ? (a&3)|((b&62)<<1)|((c&28)<<5)
    :mode==1 ? (a&7)|(b<<3)|((c&28)<<8)
    :(a&3)|((b&62)<<1)|((c&62)<<6)|((at(dst,w,x,y-3)!=0)<<12);
   U hit=symbol(r,ctx);
   if(r->error)return 0;
   a=(a<<1)|hit;
   if(!hit){dst[y*w+x]=0;continue;}
   if(!k)return 0;
   U id=1;
   if(k>1){
    U l=at(dst,w,x-1,y),u=at(dst,w,x,y-1),ul=at(dst,w,x-1,y-1),ur=at(dst,w,x+1,y-1);
    U g=(l==ul&&u)?u:l?l:u?u:ur?ur:ul?ul:prev;
    U ci=8192+(l>0)+((u>0)<<1)+((ul>0)<<2)+((ur>0)<<3)+((l==u)<<4)+((l==ul)<<5)+((u==ur)<<6)+((prev==g)<<7);
    if(!symbol(r,ci))id=g;
    else{
     U node=1;
     for(U i=0;i<nb;i++)node=2*node+symbol(r,8704+g*64+node);
     U q=node-(1u<<nb)+1;id=q+(q>=g);
     if(id>k)return 0;
    }
   }
   prev=id;dst[y*w+x]=(B)id;
  }
 }
 return !r->error && r->size==r->pos+(r->bits<4);
}
API int a2q_read(const B*src,U bytes,U w,U h,U k,B*dst,U count){
 if(!src||!dst||!w||!h||w>8192||h>8192||w*h>16777216||k>60||count!=w*h||
    bytes<11||bytes>count*2+65536||memcmp(src,"A2Q1",4)||src[4]+256u*src[5]!=w||
    src[6]+256u*src[7]!=h||src[8]!=k)return 0;
 if(src[9]==3){
  if(bytes!=11||src[10]>k)return 0;
  memset(dst,src[10],count);return 1;
 }
 if(src[9]>2||bytes<15||memcmp(src+bytes-4,"\0\0\0\0",4))return 0;
 Reader*r=(Reader*)calloc(1,sizeof(Reader));if(!r)return 0;
 r->src=src;r->size=bytes;
 U ok=decode(r,(int)w,(int)h,k,src[9],dst);
 free(r);return (int)ok;
}

