"""Decode-only C bindings for the two-plane aperture profile."""
import ctypes as C,hashlib,json,os,struct,time
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[1]
def valid(v,why='aperture validation'):
 if not v:raise ValueError(why)
def sha(bytes_):return hashlib.sha256(bytes_).hexdigest()
def lib(n):
 return C.CDLL(str(ROOT/'build'/(n+('.dll'if os.name=='nt'else'.so'))))
Ptr=C.c_void_p;I=C.c_int32
def fn(obj,name,*args):
 f=getattr(obj,name);f.argtypes=args;f.restype=I;return f
def addr(x):
 valid(x.flags.c_contiguous,'strided data')
 return x.ctypes.data
def checked(v,d):
 valid(type(v)==np.ndarray and v.ndim==2 and v.dtype==np.uint16 and v.flags.c_contiguous and d in (8,16),'plane')
 valid(64<=min(v.shape)<=max(v.shape)<=4096 and (d==16 or v.max()<=255),'range')
def params(c):
 valid(len(c)==21 and all(type(i)==int and -32768<=i<=32767 for i in c) and sum(map(abs,c))<=120000,'horizon weights')
 return np.array(c,'<i2')
class Horizon:
 def __init__(self,variant=''):
  dll=lib('ha'+variant)
  self.render=fn(dll,'ha_rows',Ptr,I,I,I,Ptr,Ptr,I,I,Ptr,I,Ptr)
  self.tile=np.zeros((64,64),'u2')
 def apply(self,h,d,o,a,c,mode,lut=(),check=True):
  if check:
   checked(h,d)
   
  valid(mode in [2,3] and o.shape==h.shape and o.flags.writeable and o.dtype==np.uint16 and not np.shares_memory(h,o),'output')
  cv=params(c)
  if mode==3:
   valid(1<=len(lut)<=256 and all(type(n)==int and abs(n)<65536 for n in lut),'companding')
   lv=np.asarray(lut,'i4')
  valid(self.render(addr(h),h.shape[1],h.shape[0],d,addr(cv),addr(o),a,mode,addr(lv) if mode==3 else None,len(lut),addr(self.tile)),'predict')
  return o
MAGIC=b'A2HA\x01\r\n\x1a'
HEADER=struct.Struct('<8sII32s32s')
HASH=lambda a:hashlib.sha256(a).digest()
CEIL=136_000_000
def integer(v,lo,hi):return type(v)is int and lo<=v<=hi
def pairs(t):
 z=dict(t);valid(len(z)==len(t),'duplicate key')
 return z
class Stream:
 def __init__(self,variant=''):
  dll=lib('stream'+variant)
  self.inv=fn(dll,'unfilter',Ptr,I,I,I,I)
  self.unpack=fn(dll,'decode8',Ptr,I,Ptr,I,I,Ptr)
  self.lookup=np.empty(4096,'u4')
 def restore(self,ptr,out,bits,row):
  valid(out.dtype==np.uint16 and out.flags.writeable)
  valid(len(row)==(bits+7)//8+1)
  for j,n in enumerate(row[1:]):
   valid(self.unpack(ptr,n,addr(out),out.size,j*8,addr(self.lookup)),'entropy stream')
   ptr+=n
  valid(self.inv(addr(out),out.shape[1],out.shape[0],bits,row[0]),'filter')
  return ptr
def canonical_meta(doc):
 keys={'schema','profile','w','h','units','scale_m','offset_m','seam','h_bits','ao_bits','res_bits','height_sha256','ao_sha256','weights','lut','planes','kernel','encoding'}
 valid(type(doc)is dict and set(doc)==keys,'schema')
 valid(doc['schema']=='ha_map_v1' and doc['profile']in ('HA16','HRA','APX')and doc['kernel']=='h6q14'and doc['encoding']=='ans12x4' and doc['seam']=='repeat' and doc['units']=='m','identity')
 h,w=doc['h'],doc['w'];d,a,t=doc['h_bits'],doc['ao_bits'],doc['res_bits']
 valid(integer(w,64,4096)and integer(h,64,4096)and all(type(b)==int and b in (8,16)for b in (d,a)),'geometry')
 valid(integer(t,1,16),'codes')
 for k in ['height_sha256','ao_sha256']:
  v=doc[k];valid(type(v)==str and len(v)==64 and all(j in '0123456789abcdef' for j in v),'hash')
 scale,offset=doc['scale_m'],doc['offset_m']
 valid((scale is None and offset is None)or(all(type(k)in (int,float) and -100<=k<=100 for k in (scale,offset))and scale>0),'meters')
 valid(type(doc['weights'])==list,'coeff');params(doc['weights'])
 lut=doc['lut']
 valid(type(lut)==list,'table')
 if doc['profile']=='APX':valid(t==a and not lut,'profile')
 else:
  valid((d==8 and t in (4,5))if doc['profile']=='HA16'else (t in (5,6,7,8)),'runtime precision')
  valid(0<len(lut)<=1<<t and all(integer(i,1-(1<<a),(1<<a)-1)for i in lut)and sorted(set(lut))==lut and 0 in lut,'compander')
 rows=doc['planes'];valid(type(rows)==list and len(rows)==2,'planes')
 for row,bits in zip(rows,[d,t]):
  valid(type(row)==list and len(row)==1+(bits+7)//8 and integer(row[0],0,5) and all(integer(x,528,528+2*w*h) for x in row[1:]),'stream')
 return doc
def prefix(data):
 valid(len(data)==80,'header')
 tag,n,b,hh,hp=HEADER.unpack(data)
 valid(tag==MAGIC and 1<=n<=8192 and 1<=b<=CEIL,'header bounds')
 return n,b,hh,hp
def meta(head,buf,total):
 n,b,hh,hp=prefix(head)
 valid(total==80+n+b and len(buf)==n and HASH(buf)==hh,'metadata checksum or length')
 doc=canonical_meta(json.loads(buf.decode('utf8'),object_pairs_hook=pairs,parse_int=lambda s:-0.0 if s=='-0'else int(s)))
 valid(sum(sum(s[1:])for s in doc['planes'])==b,'payload length')
 return doc,hp
def parse(b):
 valid(type(b)==bytes and len(b)>80)
 n=prefix(b[:80])[0]
 doc,hp=meta(b[:80],b[80:80+n],len(b))
 valid(HASH(memoryview(b)[80+n:])==hp,'payload integrity')
 return doc,80+n
class Codec:
 def __init__(self,variant=''):
  self.api=Horizon(variant)
  self.an=Stream(variant)
  self.work=self.an.lookup.nbytes+self.api.tile.nbytes
 def decode(self,b,dst=None):
  t=time.perf_counter_ns()
  doc,start=parse(b)
  h,w,d,a=doc['h'],doc['w'],doc['h_bits'],doc['ao_bits']
  if dst is None:dst=np.empty((2,h,w),'<u2')
  valid(dst.dtype==np.uint16 and dst.shape==(2,h,w) and dst.flags.c_contiguous and dst.flags.writeable,'destination')
  height,ao=dst
  ptr=C.cast(C.c_char_p(b),Ptr).value
  valid(dst.flags.aligned and (ptr+len(b)<=addr(dst) or addr(dst)+dst.nbytes<=ptr),'alignment or alias')
  begin=time.perf_counter_ns()
  p=self.an.restore(ptr+start,height,d,doc['planes'][0])
  p=self.an.restore(p,ao,doc['res_bits'],doc['planes'][1]);valid(p==ptr+len(b))
  mid=time.perf_counter_ns()
  self.api.apply(height,d,ao,a,doc['weights'],2 if doc['profile']=='APX'else 3,doc['lut'],check=False)
  end=time.perf_counter_ns()
  valid(sha(height)==doc['height_sha256'] and sha(ao)==doc['ao_sha256'],'raster digest')
  return dst,dict(directory_and_integrity=(begin-t)/1.e6,entropy=(mid-begin)/1.e6,reconstruct=(end-mid)/1.e6,
    verification=(time.perf_counter_ns()-end)/1.e6,workspace=self.work,header=start,output=dst.nbytes,codec_heap=0)
