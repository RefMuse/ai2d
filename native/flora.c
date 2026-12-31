/* M5P3. Caller verifies digests and provides disjoint aligned buffers.
 * C uses two's complement + arithmetic right shift. Floor-division semantics are mirrored in Rust & JS.
 */
#include "range.h"
#include "horizon.h"
#include <stddef.h>
#define W 2048
#define WW (W*W)
#define CHUNK 4000000
typedef uint8_t u8;
typedef uint16_t u16;
typedef int16_t i16;
typedef int32_t i32;
typedef uint32_t u32;
typedef struct {
 u8 zoom[2][8][W];
 i16 randbuf[16][W+32],temp[W+32],ma[W],mb[W];
 int sum[W*2];
 u8 lx[4][W+64];
 u8 hr[6][2][W];
 u8 m[6][W];
 u16 hh[W+64],vis[W];
} Line;
typedef struct {
 u32 tab[4096];
 int inv[8192],off[7],at[W+1];
 i16 co[24];
 Line line[2];
 u8 bytes[];
} Context;
#define PRE ((int)offsetof(Context,bytes))
static INL int rd(const u8*p){return p[0]+((int)p[1]<<8);}
static INL int sg(int x){return x>=128?x-256:x;}
static INL int sat8(int x){return x<0?0:x>255?255:x;}
static INL int cap(int x,int a,int b){return x<a?a:x>b?b:x;}
static INL int absv(int x){return x<0?-x:x;}
API int fixed_bytes(void){return PRE;}
API int scratch_size(const u8*p,int bytes){
 if(!p||bytes<512||bytes>CHUNK||memcmp(p,"M5P3",4)||rd(p+4)!=512||rd(p+6)!=W||read32(p+60)!=(u32)bytes)return 0;
 if(p[479]==4){
  if(p[56]||((p[57]|p[58])&46)||memcmp(p+176,p+208,32))return 0;
  for(int j=0;j<480;j++)if(((j>=106&&j<112)||(j>=128&&j<176)||(j>=304&&j<400)||(j>=465&&j<474))&&p[j])return 0;
 }
 if(p[474]>32||p[475]>1)return 0;
 {
  if(!rd(p+52)||!rd(p+54)||p[367]||(p[476]!=1&&p[476]!=2)||(p[479]&&p[479]!=4))return 0;
  if(p[476]==1&&(rd(p+106)||read32(p+108)||rd(p+477)))return 0;
  if(p[477]>16||!(p[478]==0||p[478]==1||p[478]==2||p[478]==4))return 0;
  if(p[476]==2)for(int t=0;t<6;t++)if(absv(sg(p[106+t]))>96 || (t%3>=p[15]&&p[106+t]))return 0;
  for(int i=0;i<9;i++){
   int offset=340+3*i;
   if(absv(rd(p+offset)+sg(p[offset+2])*65536)>WW||read32(p+304+4*i)>(u32)WW*255)return 0;
  }
 }
 for(int i=462;i<471;i++)if(absv(sg(p[i]))>64)return 0;
 if(p[15]<1||p[15]>3||p[57]>63||rd(p+52)>720||rd(p+54)>720)return 0;
 if(rd(p+58)){
  if(p[476]!=2||(p[58]&0xc0)!=0x80||!(p[58]&63))return 0;
  for(int j=0;j<2;j++)if(((p[59]>>(4*j)&15)!=0)!=((p[58]&p[57]&(1<<j))!=0))return 0;
 }
 int mem=PRE,pos=512;
 for(int i=0;i<7;i++){
  if(i<6 && (p[9+i]<6||p[9+i]>10))return 0;
  unsigned n=i==6?read32(p+44):1u<<(2*p[9+i]);
  unsigned len=read32(p+16+4*i);
  if(p[479]==4&&(46>>i&1)){if(len||p[9+i]!=6)return 0;mem+=n;continue;}
  if(n<1||n>1048576||len<528||len>528+2*n||pos+len>(unsigned)bytes)return 0;
  mem+=n;pos+=len;
 }
 if(pos!=bytes||mem>4000000||(mem-PRE>3600000))return 0;
 for(int t=0;t<16;t++){
  const u8*r=p+112+t;
  {
   int a=r[64],b=r[80],c=r[96],d=r[112];
   if((p[476]==1||((t&3)>=p[15]))&&r[160])return 0;
   if((t&3)<p[15]){if(!(a+b)||a+b>63||!(c+d)||c+d>63||a*d!=b*c)return 0;}
   else if(a|b|c|d)return 0;
  }
  if(absv(sg(r[4*16]))+absv(sg(r[5*16]))>63||absv(sg(r[6*16]))+absv(sg(r[7*16]))>63||
     absv(sg(r[9*16]))>70||absv(sg(r[10*16]))>(p[476]==2?96:10)||absv(sg(r[11*16]))>28)return 0;
 }
 int bound=0;for(int t=0;t<21;t++)bound+=absv((i16)rd(p+64+2*t));
 return bound<=120000?mem:0;
}
static INL void unstep(u8*b,int s){
 for(int y=0;y<s;y++,b+=s){
  int x=0,prev=0;
#ifndef NO_SIMD
  for(;x+16<=s;x+=16){
   __m128i a=_mm_loadu_si128((const __m128i*)(b+x));
   a=_mm_add_epi8(a,_mm_slli_si128(a,1));a=_mm_add_epi8(a,_mm_slli_si128(a,2));
   a=_mm_add_epi8(a,_mm_slli_si128(a,4));a=_mm_add_epi8(a,_mm_slli_si128(a,8));
   a=_mm_add_epi8(a,_mm_set1_epi8((char)prev));prev=_mm_extract_epi8(a,15);
   if(y)a=_mm_add_epi8(a,_mm_loadu_si128((const __m128i*)(b+x-s)));
   _mm_storeu_si128((__m128i*)(b+x),a);
  }
#endif
  for(;x<s;x++){prev=(prev+b[x])&255;b[x]=(u8)(prev+(y?b[x-s]:0));}
 }
}
/* A tagged reversible spatial predictor, applied IN PLACE before synthesis.
   Missing raster neighbours contribute zero. Only the first two weighted planes carry an index step. */
static int inverse_neighbors(u8*b,int w,int plane,int weighted,int step){
 for(int y=0;y<w;y++){
  u8*r=b+y*w;int l=0,ul=0;
  const u8*up=y?r-w:NULL;
  if(weighted){
   for(int i=0;i<w;i++){
    int u=up?up[i]:0,ur=(up&&i+1<w)?up[i+1]:0;
    int a=plane==0?((5*l+4*u-2*ul+ur+4)>>3):((2*l+u+ur+2)>>2);
    l=r[i]=(u8)(r[i]+a);ul=u;
   }
  }else{
   for(int i=0;i<w;i++){
    int u=up?up[i]:0;
    int mn=l<u?l:u,mx=l>u?l:u;
    int a=l+u-cap(ul,mn,mx);
    l=r[i]=(u8)(r[i]+a);ul=u;
   }
  }
 }
 if(step>1){
  int maxcode=255/step;for(int i=0;i<w*w;i++)if(b[i]>maxcode)return 0;
  for(int i=0;i<w*w;i++)b[i]=(u8)(b[i]*step);
 }
 return 1;
}
/* z=round(127*65536/sqrt(65536+128k)) by monotonic exact integer threshold. */
static void normal_table(int*tab){
 int z=32512;
 for(int i=0;i<8192;i++){
  while((int64_t)(2*z-1)*(2*z-1)*(65536+i*128)>4LL*8323072*8323072)--z;
  tab[i]=z;
 }
}
API int prepare(const u8*p,int bytes,Context*c,int size){
 int need=scratch_size(p,bytes);if(!c||!need||size!=need)return 0;
 int pos=512,offset=0;
 for(int i=0;i<7;i++){
  int s=i<6?1<<p[9+i]:1, n=i<6?s*s:read32(p+44),bl=read32(p+16+4*i);
  c->off[i]=offset;
  u8*out=c->bytes+offset;
  if(!bl){memset(out,0,n);offset+=n;continue;}
  if(!decode8(p+pos,bl,out,n,0,c->tab))return 0;
  if(i<6&&(p[58]>>i&1)){
   if(!inverse_neighbors(out,s,i,p[57]>>i&1,i<2?(p[59]>>(4*i)&15):0))return 0;
  }else if(i<6&&(p[57]>>i&1))unstep(out,s);
  if(i==4||i==5){for(int j=0;j<n;j++)if(out[j]>127)return 0;}
  pos+=bl;offset+=n;
 }
 int q=0,end=read32(p+44);const u8*t=c->bytes+c->off[6];
 for(int y=0;y<W;y++){
  c->at[y]=q;
  int last=-1;
  for(int x=0;x<W;){
   if(q>=end)return 0;
   int v=t[q++];
   if(v>=128){if(q>=end||!t[q])return 0;v=(v&127)+128*t[q++];}
   if((v&3)>=p[15]||last==(v&7))return 0;
   last=v&7;x+=1+(v>>3);if(x>W)return 0;
  }
 }
 if(q!=end)return 0;
 c->at[W]=q;
 for(int j=0;j<21;j++)c->co[j]=(i16)rd(p+64+2*j);
 normal_table(c->inv);
 return 1;
}
static INL void tags(const Context*c,u8*dst,int y){
 const u8*b=c->bytes+c->off[6];
 for(int j=c->at[y];j<c->at[y+1];){
  int v=b[j++];if(v>=128)v=(v&127)+128*b[j++];
  int n=1+(v>>3);if(n==1)*dst=(u8)(v&7);else memset(dst,v&7,n);
  dst+=n;
 }
}
API void read_mask(const Context*c,u8*dst){for(int y=0;y<W;y++)tags(c,dst+y*W,y);}
/* Coordinates are global. Every octave closes on the material's torus only. */
static INL unsigned mix32(unsigned a){
 a^=a>>16;a*=0x7feb352du;a^=a>>15;a*=0x846ca68bu;return a^(a>>16);
}
static INL int random_value(unsigned v){return (int)((v&255)+((v>>8)&255)+((v>>16)&255)+(v>>24))-510;}
static void fillrow(Line*r,const Context*c,u32 seed,int y){
 y&=W-1; int row=y&3;u8*dst=r->lx[row]+32;
 tags(c,dst,y);dst[-1]=dst[W-1];dst[W]=dst[0];
}
/* Half-texel grid, horizontally rounded first. At most two source rows per plane. */
static INL void spread(const u8*src,u8*dst,int d){
 int s=W>>d,step=1<<d;
 for(int x=0;x<s;x++){
  int a=src[x],b=src[(x+1)&(s-1)];
  for(int j=0;j<step;j++)
   dst[(x*step+step/2+j)&(W-1)]=(u8)((a*(step*2)+(b-a)*(j*2+1)+step)>>(d+1));
 }
}
static INL void hor(const u8*src,u8*dst,int d){
 switch(d){
  case 1:spread(src,dst,1);break;case 2:spread(src,dst,2);break;case 3:spread(src,dst,3);break;
  case 4:spread(src,dst,4);break;default:spread(src,dst,5);
 }
}
static INL void vert(const u8*a,const u8*b,u8*f,int d,int t){
 int n=2<<d;
 for(int x=0;x<W;x++)f[x]=(u8)(((n-t)*a[x]+t*b[x]+n/2)>>(d+1));
}
/* 6-tap half-sample reconstruction. 128 total, separately rounded axis passes. */
static INL int phase6(int a,int b,int c,int d,int e,int f){
 return sat8((4*a-17*b+114*c+35*d-9*e+f+64)>>7);
}
static void sharp_row(Line*r,const u8*plane,int j,int y,int start){
 int axis=(y&1)?1:-1,cy=y>>1;
 u8*src[6];
 for(int t=0;t<6;t++){
  int idx=(cy+(t-2)*axis)&1023;
  src[t]=r->zoom[j][idx&7];
  if(y==start||t==5){
   const u8*in=plane+idx*1024;
   for(int x=0;x<1024;x++){
    int a=in[(x-3)&1023],b=in[(x-2)&1023],cc=in[(x-1)&1023],d=in[x],e=in[(x+1)&1023],f=in[(x+2)&1023],g=in[(x+3)&1023];
    src[t][x*2]=phase6(f,e,d,cc,b,a);src[t][x*2+1]=phase6(b,cc,d,e,f,g);
   }
  }
 }
 for(int x=0;x<W;x++)r->m[j][x]=(u8)phase6(src[0][x],src[1][x],src[2][x],src[3][x],src[4][x],src[5][x]);
}
static INL void macro(Line*r,const u8*p,const Context*c,int y,int start){
 for(int j=0;j<6;j++){
  int d=11-p[9+j],n=1<<d,s=W>>d,i=(y-n/2)&(W-1),u=i>>d,t=(i&(n-1))*2+1;
  const u8*plane=c->bytes+c->off[j];
  if(j<2&&p[475]&&d==1){sharp_row(r,plane,j,y,start);continue;}
  u8*a=r->hr[j][u&1],*b=r->hr[j][1-(u&1)];
  if(y==start)hor(plane+u*s,a,d);
  if(t==1||y==start)hor(plane+((u+1)&(s-1))*s,b,d);
  switch(d){
   case 1:vert(a,b,r->m[j],1,t);break;case 2:vert(a,b,r->m[j],2,t);break;
   case 3:vert(a,b,r->m[j],3,t);break;case 4:vert(a,b,r->m[j],4,t);break;default:vert(a,b,r->m[j],5,t);
  }
 }
}

/* The output holds 12-bit relative height left-shifted four bits in a little-endian word,
   then planar R G B, normal XYZ (+Y), AO and roughness.
   No auxiliary pixels persist. Each core owns a private ring, no shared mutable state across packets. */
#ifndef NO_SIMD
typedef __m256i V;
typedef __m128i H;
static INL V vi(int v){return _mm256_set1_epi16((short)v);}
static INL H get16(const void*p){return _mm_loadu_si128((const H*)p);}
static INL V getw(const void*p){return _mm256_loadu_si256((const V*)p);}
static INL V getu(const void*p){return _mm256_cvtepu8_epi16(get16(p));}
static INL V plus(V a,V b){return _mm256_add_epi16(a,b);}
static INL V sub(V a,V b){return _mm256_sub_epi16(a,b);}
static INL V times(V a,V b){return _mm256_mullo_epi16(a,b);}
static INL V q(const u8*p,H c,int idx){
 H v=_mm_shuffle_epi8(get16(p+112+16*idx),c);
 return idx==8?_mm256_cvtepu8_epi16(v):_mm256_cvtepi8_epi16(v);
}
static INL void put8(u8*p,V v){
 _mm_storeu_si128((H*)p,_mm_packus_epi16(_mm256_castsi256_si128(v),_mm256_extracti128_si256(v,1)));
}
#endif

/* Two filters share one seeded field. Each 9 x 9 dihedral-symmetric kernel has 15 orbit coefficients.
   A nonlinear material curve raises clustered tuft tips or deepens mineral pits. */
static INL int key2(int dy,int dx){int i=maxi(dx,dy),j=mini(dx,dy);return i*(i+1)/2+j;}
static void refill(Line*r,u32 seed,int y,int spike){
 y&=W-1;
 i16*src=r->randbuf[y&15]+16;
 for(int x=0;x<W;x++){
  u32 k=mix32(seed+(unsigned)(y*W+x));
  int w=random_value(k);
  int z=((int)(k&255u)>=238?208:0)-15;
  src[x]=(i16)(w+((z*spike+16)>>5));
 }
 for(int k=0;k<4;k++){src[W+k]=src[k];src[k-4]=src[W+k-4];}
}
static void orbit(Line*r,const u8*p,int y){
 int *a=r->sum,*b=r->sum+W;
 memset(a,0,sizeof(r->sum));
 for(int j=0;j<=4;j++){
  const i16*u=r->randbuf[(y-j)&15]+16,*d=r->randbuf[(y+j)&15]+16;
  i16*m=r->temp+16;
  if(j){for(int x=-4;x<W+4;x++)m[x]=(i16)(u[x]+d[x]);}
  else memcpy(m-4,u-4,2*(W+8));
  for(int i=0;i<=4;i++){
   int idx=key2(j,i),ka=sg(p[432+idx]),kb=sg(p[447+idx]);
   if((ka|kb)==0)continue;
   if(!i){
    for(int x=0;x<W;x++){int s=m[x];a[x]+=ka*s;b[x]+=kb*s;}
   }else{
    for(int x=0;x<W;x++){int s=m[x-i]+m[x+i];a[x]+=ka*s;b[x]+=kb*s;}
   }
  }
 }
 for(int x=0;x<W;x++){r->ma[x]=(i16)cap((a[x]+64)>>7,-510,510);r->mb[x]=(i16)cap((b[x]+64)>>7,-510,510);}
}
static INL int curve(int v,int skew){return cap(v+(((absv(v)-44)*skew+32)>>6),-510,510);}
static INL int tagof(const u8*p,const Line*r,int y,int x){
 int j=x+32,v=r->lx[y&3][j];
 int edge=((r->lx[(y-1)&3][j]^v)|(r->lx[(y+1)&3][j]^v)|
   (r->lx[y&3][j-1]^v)|(r->lx[y&3][j+1]^v))&3;
 return v+(edge?8:0);
}
/* Exact RGB sums per owner: a 22-bit permutation chooses the threshold of
   a one-code quantization adjustment. No pixel lists are recorded. */
static INL int rank22(unsigned i){
 i^=i>>11;i=(i*0x9e3779b1u)&(WW-1u);
 return (int)(i^(i>>11));
}
static INL int threshold(const u8*p,int ch,int o){
 p+=340+9*ch+3*o;
 return rd(p)+sg(p[2])*65536;
}
static INL int tune(const u8*p,int c,int ch,int rank,int v){
 int t=threshold(p,ch,c&3);
 return sat8(v)+(t>rank)-(t< -rank);
}
#ifndef NO_SIMD
static INL V ranks(int ix){
 V v=_mm256_add_epi32(_mm256_set1_epi32(ix),_mm256_setr_epi32(0,1,2,3,4,5,6,7));
 v=_mm256_xor_si256(v,_mm256_srli_epi32(v,11));
 v=_mm256_and_si256(_mm256_mullo_epi32(v,_mm256_set1_epi32((int)0x9e3779b1u)),_mm256_set1_epi32(WW-1));
 return _mm256_xor_si256(v,_mm256_srli_epi32(v,11));
}
static INL V bump8(V lookup,V k,V rank){
 V t=_mm256_permutevar8x32_epi32(lookup,k);
 return _mm256_sign_epi32(_mm256_and_si256(_mm256_cmpgt_epi32(_mm256_abs_epi32(t),rank),_mm256_set1_epi32(1)),t);
}
static INL V format16(V value,V a,V b,V ia,V ib,const u8*p,int z){
 V l=_mm256_setr_epi32(threshold(p,z,0),threshold(p,z,1),threshold(p,z,2),0,0,0,0,0);
 V delta=_mm256_permute4x64_epi64(_mm256_packs_epi32(bump8(l,ia,a),bump8(l,ib,b)),0xd8);
 return plus(_mm256_min_epi16(vi(255),_mm256_max_epi16(value,vi(0))),delta);
}
#endif
static INL void surf1(Line*r,const u8*p,u8*out,int y,int x){
 int ix=y*W+x,c=tagof(p,r,y,x);
 #define P(j) sg(p[112+c+(j)*16])
 int m=curve(r->ma[x],P(11)),f=curve(r->mb[x],sg(p[462+(c&3)]));
 int h0=r->m[0][x];
 int ch=m*P(4)+f*P(5),cy=m*P(6)+f*P(7);
 int h=cap((h0+P(0))*16+((ch*r->m[4][x]+128)>>8),0,4095);
 int gm=r->m[1][x]+(((h0-128)*sg(p[56])+32)>>6)+P(1),gf=(cy*r->m[5][x]+2048)>>12;
 int g=gm+gf;
 if(p[476]==2){
  int owner=c&3;
  g+=(((gm-p[471+owner])*sg(p[106+owner])+128)>>8)+((gf*sg(p[109+owner])+128)>>8);
 }
 int lum=cap(g,0,255)-p[471+(c&3)];
 int a=((sg(p[465+(c&3)])*lum+32)>>6);
 int b=((sg(p[468+(c&3)])*lum+32)>>6);
 ((u16*)out)[ix]=(u16)(h*16);
 int rank=rank22((unsigned)ix);
 int red=g+r->m[2][x]-128+P(2)+a;
 out[2*WW+ix]=sat8(tune(p,c,0,rank,red));out[3*WW+ix]=sat8(tune(p,c,1,rank,g));
 int blue=g+r->m[3][x]-128+P(3)+b;
 out[4*WW+ix]=sat8(tune(p,c,2,rank,blue));
 if(p[478])return;
 int rough=p[476]==2?(((h-2048)*P(9)+(h-(h0+P(0))*16)*P(10)+512)>>10):((((h>>4)-128)*P(9)+m*P(10)+32)>>6);
 out[9*WW+ix]=sat8(p[112+16*8+c]+rough);
 #undef P
}
#ifndef NO_SIMD
static INL void surf16(Line*r,const u8*p,u8*out,int y,int x){
 int z=y&3,up=(y+3)&3,dn=(y+1)&3,j=32+x,ix=y*W+x;
 u8*cur=r->lx[z]+j;H t=get16(cur);
 H same;
 // A crevice changes cavity response only. The feather key checks ownership bits exclusively.
 H delta=_mm_or_si128(_mm_or_si128(_mm_xor_si128(t,get16(cur-1)),_mm_xor_si128(t,get16(cur+1))),
     _mm_or_si128(_mm_xor_si128(t,get16(r->lx[up]+j)),_mm_xor_si128(t,get16(r->lx[dn]+j))));
 same=_mm_cmpeq_epi8(_mm_and_si128(delta,_mm_set1_epi8(3)),_mm_setzero_si128());
 H c=_mm_or_si128(t,_mm_andnot_si128(same,_mm_set1_epi8(8)));
 V m=getw(r->ma+x),f=getw(r->mb+x);
 H region=_mm_and_si128(c,_mm_set1_epi8(3));
 #define PROP(z) _mm256_cvtepi8_epi16(_mm_shuffle_epi8(get16(p+(z)),region))
 V f0=PROP(462);
 f=plus(f,_mm256_srai_epi16(plus(vi(32),times(sub(_mm256_abs_epi16(f),vi(44)),f0)),6));
 f=_mm256_max_epi16(vi(-510),_mm256_min_epi16(vi(510),f));
 #define Q(n) q(p,c,n)
 m=plus(m,_mm256_srai_epi16(plus(vi(32),times(sub(_mm256_abs_epi16(m),vi(44)),Q(11))),6));
 m=_mm256_max_epi16(vi(-510),_mm256_min_epi16(vi(510),m));
 V a=plus(times(m,Q(4)),times(f,Q(5))),b=plus(times(m,Q(6)),times(f,Q(7)));
 V h0=getu(r->m[0]+x);
 V hf=_mm256_mulhrs_epi16(a,_mm256_slli_epi16(getu(r->m[4]+x),7));
 V h=plus(_mm256_slli_epi16(plus(h0,Q(0)),4),hf);
 h=_mm256_min_epi16(vi(4095),_mm256_max_epi16(vi(0),h));
 _mm256_storeu_si256((V*)(out+ix*2),_mm256_slli_epi16(h,4));
 V gm=plus(plus(getu(r->m[1]+x),Q(1)),_mm256_srai_epi16(plus(times(sub(h0,vi(128)),vi(sg(p[56]))),vi(32)),6));
 V gf=_mm256_mulhrs_epi16(b,_mm256_slli_epi16(getu(r->m[5]+x),3)),g=plus(gm,gf);
 V pivot=_mm256_cvtepu8_epi16(_mm_shuffle_epi8(get16(p+471),region));
 if(p[476]==2){
  V mid=_mm256_mulhrs_epi16(sub(gm,pivot),_mm256_slli_epi16(PROP(106),7));
  V micro=_mm256_mulhrs_epi16(gf,_mm256_slli_epi16(PROP(109),7));
  g=plus(g,plus(mid,micro));
 }
 V lum=sub(_mm256_min_epi16(vi(255),_mm256_max_epi16(vi(0),g)),pivot);
 V ar=_mm256_srai_epi16(plus(vi(32),times(PROP(465),lum)),6);
 V ab=_mm256_srai_epi16(plus(vi(32),times(PROP(468),lum)),6);
 V red=plus(plus(ar,sub(g,vi(128))),plus(getu(r->m[2]+x),Q(2)));
 V blue=plus(plus(ab,sub(g,vi(128))),plus(getu(r->m[3]+x),Q(3)));
 {
  V lo=ranks(ix),hi=ranks(ix+8),ia=_mm256_cvtepu8_epi32(region),ib=_mm256_cvtepu8_epi32(_mm_srli_si128(region,8));
  red=format16(red,lo,hi,ia,ib,p,0);g=format16(g,lo,hi,ia,ib,p,1);blue=format16(blue,lo,hi,ia,ib,p,2);
 }
 put8(out+2*WW+ix,red);
 put8(out+3*WW+ix,g);
 put8(out+4*WW+ix,blue);
 if(p[478])return;
 if(p[476]==2){
  V slow=sub(h,vi(2048)),micro=sub(h,_mm256_slli_epi16(plus(h0,Q(0)),4));
  V ra=Q(9),rb=Q(10),add=_mm256_set1_epi32(512);
  V left=_mm256_madd_epi16(_mm256_unpacklo_epi16(slow,micro),_mm256_unpacklo_epi16(ra,rb));
  V right=_mm256_madd_epi16(_mm256_unpackhi_epi16(slow,micro),_mm256_unpackhi_epi16(ra,rb));
  V resp=_mm256_packs_epi32(_mm256_srai_epi32(_mm256_add_epi32(left,add),10),_mm256_srai_epi32(_mm256_add_epi32(right,add),10));
  put8(out+9*WW+ix,plus(Q(8),resp));
 }else{
  V rough=plus(times(sub(_mm256_srli_epi16(h,4),vi(128)),Q(9)),times(m,Q(10)));
  put8(out+9*WW+ix,plus(Q(8),_mm256_srai_epi16(plus(vi(32),rough),6)));
 }
 #undef PROP
 #undef Q
}
#endif

static int synth2(const u8*p,Context*c,u8*out,int lane,int lanes){
 Line*r=c->line+lane;int start=W*lane/lanes,end=W*(lane+1)/lanes;
 u32 seed=read32(p+48);
 fillrow(r,c,seed,start-1);fillrow(r,c,seed,start);
 for(int y=start-4;y<start+4;y++)refill(r,seed,y,p[474]);
 for(int y=start;y<end;y++){
  refill(r,seed,y+4,p[474]);
  int v=(y+1)&(W-1);u8*t=r->lx[v&3]+32;
  tags(c,t,v);t[-1]=t[W-1];t[W]=t[0];
  macro(r,p,c,y,start);orbit(r,p,y);
#ifdef NO_SIMD
  for(int x=0;x<W;x++)surf1(r,p,out,y,x);
#else
  for(int x=0;x<W;x+=16)surf16(r,p,out,y,x);
#endif
 }
 return 1;
}

API int generate(const u8*p,Context*c,u8*out,int lane,int lanes){
 if(!p||!c||!out||lane<0||lane>=lanes||lanes<1||lanes>2)return 0;
 return synth2(p,c,out,lane,lanes);
}
static INL void normal1(const Line*r,const int*inv,u8*out,int j,int x,const u16*pu,const u16*pd,int sx,int sy){
 const u16*h=r->hh+32+x;
 int a=((h[-1]-h[1])*sx+32768)>>16,b=(((int)pd[x]-pu[x])*sy+32768)>>16;
 int z=inv[(a*a+b*b+64)>>7];
 out[5*WW+j]=(u8)((a*z+(128<<16))>>16);out[6*WW+j]=(u8)((b*z+(128<<16))>>16);
 out[7*WW+j]=(u8)((z+32768)>>8);
}
#ifndef NO_SIMD
static INL V U(const u16*src){return _mm256_cvtepu16_epi32(get16(src));}
static INL V grad8(V a,V b,int k){
 return _mm256_srai_epi32(_mm256_add_epi32(_mm256_set1_epi32(32768),_mm256_mullo_epi32(
   _mm256_sub_epi32(a,b),_mm256_set1_epi32(k))),16);
}
static INL void put8x32(u8*p,V v){
 H t=_mm_packs_epi32(_mm256_castsi256_si128(v),_mm256_extracti128_si256(v,1));
 _mm_storel_epi64((H*)p,_mm_packus_epi16(t,t));
}
static INL void normal8(const Line*r,const int*inv,u8*out,int j,int x,const u16*pu,const u16*pd,int sx,int sy){
 const u16*h=r->hh+32+x;V a=grad8(U(h-1),U(h+1),sx),b=grad8(U(pd+x),U(pu+x),sy);
 V s=_mm256_add_epi32(_mm256_mullo_epi32(a,a),_mm256_mullo_epi32(b,b));
 V v=_mm256_srli_epi32(_mm256_add_epi32(s,_mm256_set1_epi32(64)),7);
 V zz=_mm256_i32gather_epi32(inv,v,4),bias=_mm256_set1_epi32(128);
 put8x32(out+5*WW+j,_mm256_add_epi32(_mm256_srai_epi32(_mm256_mullo_epi32(a,zz),16),bias));
 put8x32(out+6*WW+j,_mm256_add_epi32(_mm256_srai_epi32(_mm256_mullo_epi32(b,zz),16),bias));
 put8x32(out+7*WW+j,_mm256_add_epi32(_mm256_srli_epi32(zz,8),bias));
}
#endif
#include "footprint.h"
API int respond(const u8*p,Context*c,u8*out,int lane,int lanes){
 if(!p||!c||!out||lane<0||lane>=lanes||lanes<1||lanes>2)return 0;
 Line*r=c->line+lane;int start=W*lane/lanes,end=W*(lane+1)/lanes;
 const u16*h=(const u16*)out;
 int sx=rd(p+52),sy=rd(p+54);
 int filter=p[477],curve=p[478];
 if(curve){rough_tags(c,r,start-1);rough_tags(c,r,start);}
 for(int y=start;y<end;y++){
  const u16*s=h+y*W,*u=h+((y-1)&(W-1))*W,*d=h+((y+1)&(W-1))*W;
  memcpy(r->hh,s+W-32,64);memcpy(r->hh+32,s,W*2);memcpy(r->hh+32+W,s,64);
  if(curve)rough_row(p,c,r,h,y,out+9*WW+y*W);
#ifndef NO_SIMD
  for(int x=0;x<W;x+=16){
   predict16_line(h,W,W,x,y,8,c->co,r->vis+x,r->hh+32+x);
   put8(out+8*WW+y*W+x,getw(r->vis+x));
  }
  if(filter){
   for(int x=0;x<8;x++)cross1(c,out,h,y,x,sx,sy,filter);
   for(int x=8;x<W-8;x+=8)cross8(c,out,h,y,x,sx,sy,filter);
   for(int x=W-8;x<W;x++)cross1(c,out,h,y,x,sx,sy,filter);
  }else for(int x=0;x<W;x+=8)normal8(r,c->inv,out,y*W+x,x,u,d,sx,sy);
#else
  for(int x=0;x<W;x++){
   if(filter)cross1(c,out,h,y,x,sx,sy,filter);
   else normal1(r,c->inv,out,y*W+x,x,u,d,sx,sy);
   out[8*WW+y*W+x]=(u8)predict_at(h,W,W,x,y,8,c->co);
  }
#endif
 }
 return 1;
}
