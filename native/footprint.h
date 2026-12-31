/* Optional footprint for normals. 3x3 cross, nonnegative weights add to 64.
   Compute the derivative directly; the filtered height field is never allocated. */
static INL void cross1(const Context*c,u8*out,const u16*h,int y,int x,int sx,int sy,int k){
 const u16 *s=h+y*W,*u=h+((y-1)&(W-1))*W,*d=h+((y+1)&(W-1))*W;
 const u16 *uu=h+((y-2)&(W-1))*W,*dd=h+((y+2)&(W-1))*W;
 int l=(x-1)&(W-1),r=(x+1)&(W-1);
 int dx=s[l]-s[r],dy=d[x]-u[x];
 int xx=s[(x-2)&(W-1)]-s[(x+2)&(W-1)]+u[l]-u[r]+d[l]-d[r]-4*dx;
 int yy=dd[x]-uu[x]+d[l]-u[l]+d[r]-u[r]-4*dy;
 int a=((dx+((k*xx+32)>>6))*sx+32768)>>16;
 int b=((dy+((k*yy+32)>>6))*sy+32768)>>16;
 int v=c->inv[(a*a+b*b+64)>>7],j=y*W+x;
 out[5*WW+j]=(u8)(128+((a*v)>>16));
 out[6*WW+j]=(u8)(128+((b*v)>>16));out[7*WW+j]=(u8)(128+(v>>8));
}
#ifndef NO_SIMD
static INL V d8(const u16*a,const u16*b){return _mm256_sub_epi32(U(a),U(b));}
static INL V a8(V a,V b){return _mm256_add_epi32(a,b);}
static INL V base8(V a,V around,int w,int s){
 V d=_mm256_sub_epi32(around,_mm256_slli_epi32(a,2));
 V blur=a8(a,_mm256_srai_epi32(a8(_mm256_set1_epi32(32),_mm256_mullo_epi32(d,_mm256_set1_epi32(w))),6));
 return _mm256_srai_epi32(a8(_mm256_set1_epi32(32768),_mm256_mullo_epi32(blur,_mm256_set1_epi32(s))),16);
}
static INL void cross8(const Context*c,u8*out,const u16*h,int y,int x,int sx,int sy,int k){
 const u16 *s=h+y*W+x,*u=h+((y-1)&(W-1))*W+x,*d=h+((y+1)&(W-1))*W+x;
 const u16 *uu=h+((y-2)&(W-1))*W+x,*dd=h+((y+2)&(W-1))*W+x;
 V a=base8(d8(s-1,s+1),a8(d8(s-2,s+2),a8(d8(u-1,u+1),d8(d-1,d+1))),k,sx);
 V b=base8(d8(d,u),a8(d8(dd,uu),a8(d8(d-1,u-1),d8(d+1,u+1))),k,sy);
 V sq=a8(_mm256_mullo_epi32(a,a),_mm256_mullo_epi32(b,b));
 V v=_mm256_srli_epi32(a8(sq,_mm256_set1_epi32(64)),7);
 V iz=_mm256_i32gather_epi32(c->inv,v,4),bias=_mm256_set1_epi32(128);
 int j=y*W+x;
 put8x32(out+5*WW+j,a8(_mm256_srai_epi32(_mm256_mullo_epi32(a,iz),16),bias));
 put8x32(out+6*WW+j,a8(_mm256_srai_epi32(_mm256_mullo_epi32(b,iz),16),bias));
 put8x32(out+7*WW+j,a8(_mm256_srli_epi32(iz,8),bias));
}
#endif

static INL void rough_tags(const Context*c,Line*r,int y){
 y&=W-1;u8*t=r->lx[y&3]+32;tags(c,t,y);t[-1]=t[W-1];t[W]=t[0];
}
static INL void rough_row(const u8*p,const Context*c,Line*r,const u16*h,int y,u8*out){
 const int k=p[478];const u16*v=r->hh+32,*u=h+((y-k)&(W-1))*W,*d=h+((y+k)&(W-1))*W;
 rough_tags(c,r,y+1);
#ifdef NO_SIMD
 for(int x=0;x<W;x++){
  int id=tagof(p,r,y,x),m=v[x],a=(u[x]+d[x]+v[x-k]+v[x+k])>>2;
  int score=(m-32768)*sg(p[256+id])+(m-a)*sg(p[272+id]);
  out[x]=sat8(p[240+id]+((score+8192)>>14));
 }
#else
 const u8*t=r->lx[y&3]+32,*top=r->lx[(y+3)&3]+32,*bot=r->lx[(y+1)&3]+32;
 for(int x=0;x<W;x+=16){
  H id=get16(t+x);
  H flags=_mm_or_si128(_mm_or_si128(_mm_xor_si128(id,get16(t+x-1)),_mm_xor_si128(id,get16(t+x+1))),
     _mm_or_si128(_mm_xor_si128(id,get16(top+x)),_mm_xor_si128(id,get16(bot+x))));
  H equal=_mm_cmpeq_epi8(_mm_and_si128(flags,_mm_set1_epi8(3)),_mm_setzero_si128());
  id=_mm_or_si128(id,_mm_andnot_si128(equal,_mm_set1_epi8(8)));
  V bias=q(p,id,8),slope=q(p,id,9),tuft=q(p,id,10);
  V z=_mm256_srli_epi16(_mm256_loadu_si256((const V*)(v+x)),4);
  /* H16 is a multiple of 16. Q12*4 hence preserves the precise quarter-step mean. */
  #define height4(row) _mm256_srli_epi16(_mm256_loadu_si256((const V*)((row)+x)),4)
  V sum=plus(plus(height4(u),height4(d)),plus(height4(v-k),height4(v+k)));
  #undef height4
  V a=_mm256_slli_epi16(sub(z,vi(2048)),2),b=sub(_mm256_slli_epi16(z,2),sum);
  V hl=_mm256_madd_epi16(_mm256_unpacklo_epi16(a,b),_mm256_unpacklo_epi16(slope,tuft));
  V hr=_mm256_madd_epi16(_mm256_unpackhi_epi16(a,b),_mm256_unpackhi_epi16(slope,tuft));
  V delta=_mm256_packs_epi32(_mm256_srai_epi32(a8(hl,_mm256_set1_epi32(2048)),12),_mm256_srai_epi32(a8(hr,_mm256_set1_epi32(2048)),12));
  put8(out+x,plus(bias,delta));
 }
#endif
}

