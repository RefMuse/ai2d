#include "horizon.h"
API int ha_rows(const uint16_t*h,int w,int ht,int depth,const int16_t*c,uint16_t*ao,int adepth,
                int mode,const int32_t*lut,int n,uint16_t*tile){
 if(!valid(h,w,ht,depth)||!c||!ao||!tile||(adepth!=8&&adepth!=16)||mode<2||mode>3||
    (mode==3&&(!lut||n<1||n>256)))return 0;
 int bound=0;
 for(int j=0;j<CO;j++)bound+=abs(c[j]);
 if(bound>120000)return 0;
 int sh=depth-8,mask=(1<<adepth)-1,scale=mask/255;
 for(int by=0;by<ht;by+=B)for(int bx=0;bx<w;bx+=B){
  int rows=mini(B,ht-by),cols=mini(B,w-bx);
  for(int j=0;j<rows;j++){
   int y=by+j,x=bx;uint16_t*o=tile+j*B;
#ifndef NO_SIMD
   for(;x<mini(bx+cols,HALO);x++)o[x-bx]=(uint16_t)predict_at(h,w,ht,x,y,sh,c);
   for(;x+16<=mini(bx+cols,w-HALO);x+=16)predict16_line(h,w,ht,x,y,sh,c,o+x-bx,h+y*w+x);
#endif
   for(;x<bx+cols;x++)o[x-bx]=(uint16_t)predict_at(h,w,ht,x,y,sh,c);
  }
  for(int j=0;j<rows;j++){
   uint16_t*pix=ao+(by+j)*w+bx;
   for(int i=0;i<cols;i++){
    int p=tile[j*B+i]*scale,a=pix[i];
    if(mode==2)pix[i]=(uint16_t)((p+((a>>1)^-(a&1)))&mask);
    if(mode==3){
     if(a>=n)return 0;
     pix[i]=(uint16_t)mini(mask,maxi(0,p+lut[a]));
    }
   }
  }
 }
 return 1;
}

