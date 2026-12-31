"""Bounded C/Python reader. File bytes are copied once when the document opens."""
from pathlib import Path
import os
import ctypes as C
import struct
import json
import sys
import numpy as np
from PIL import Image
from catalog import MAGIC, LIMIT, directory, require, sha, unique

def read(path, limit=LIMIT):
    with Path(path).open('rb') as f:
        n=os.fstat(f.fileno()).st_size
        require(0<n<=limit,'file limit')
        data=f.read(n+1)
        require(len(data)==n,'file changed during read')
        return data

def library(name):
    ext='.dll' if os.name=='nt' else '.so'
    return C.CDLL(str(Path(__file__).resolve().parent/'build'/(name+ext)))

def owner(b,w,h,k):
    fn=library('owner').a2q_read
    fn.argtypes=(C.c_char_p,C.c_uint32,C.c_uint32,C.c_uint32,C.c_uint32,C.c_void_p,C.c_uint32)
    fn.restype=C.c_int
    plane=np.empty((h,w),'u1')
    require(fn(b,len(b),w,h,k,plane.ctypes.data,w*h),'semantic block')
    require(np.all(np.bincount(plane.ravel(),minlength=k+1)[1:k+1]), 'missing label')
    return plane

def material(b,four):
    require(len(b)>=512 and b[479]==(4 if four else 0),'selector')
    require(sha(b[:480]+b[512:])==b[480:512],'material digest')
    lib=library('flora')
    p,i=C.c_void_p,C.c_int
    lib.scratch_size.argtypes=(C.c_char_p,i)
    lib.prepare.argtypes=(C.c_char_p,i,p,i)
    lib.generate.argtypes=lib.respond.argtypes=(C.c_char_p,p,p,i,i)
    lib.read_mask.argtypes=(p,p)
    lib.read_mask.restype=None
    n=lib.scratch_size(b,len(b))
    require(0<n<=4_000_000,'material header')
    scratch=np.empty(n,'u1')
    area=2048**2
    out=np.empty((10,area),'u1')
    tags=np.empty(area,'u1')
    s=scratch.ctypes.data
    require(lib.prepare(b,len(b),s,n),'material stream')
    lib.read_mask(s,tags.ctypes.data)
    require(sha(tags)==b[400:432], 'physical tags')
    require(lib.generate(b,s,out.ctypes.data,0,1) and lib.respond(b,s,out.ctypes.data,0,1),'material')
    if not four:
        sums=[]
        for plane in out[2:5]:
            sums.extend(np.bincount(tags&3,weights=plane,minlength=3).tolist())
        require(tuple(sums)==struct.unpack_from('<9I',b,304),'color invariant')
        return out.tobytes()
    return out[:2].tobytes()+out[5:].tobytes()

def aperture(b,meta):
    from native.aperture import Codec,parse
    d,_=parse(b)
    require((d['w'],d['h'])==(meta['width'],meta['height']),'HA dimensions')
    expected={'HA16':('HA16',4),'HRA6':('HRA',6),'HAPX':('APX',d['ao_bits'])}[meta['profile']]
    require((d['profile'],d['res_bits'])==expected,'HA precision')
    dst,_=Codec().decode(b)
    meta['h_bits']=d['h_bits']
    meta['ao_bits']=d['ao_bits']
    meta['scale_m']=d['scale_m']
    meta['offset_m']=d['offset_m']
    return dst.tobytes()

class Decoded:
    def __init__(self,meta,raw,plane,base):
        self.meta=meta
        self.raw=raw
        self.owner=plane
        if plane is not None:plane.flags.writeable=False
        self.base=base
        self.history=[]
        self.legacy=None
    def channels(self):
        return split(self.meta,self.raw)
    def manifest(self):
        return dict(**self.meta,raw_sha256=sha(self.raw).hex(),raw_bytes=len(self.raw),base=self.base)

def decode(data):
    require(type(data) is bytes and 0<len(data)<=LIMIT and sys.byteorder=='little','expected immutable bounded LE bytes')
    if not data.startswith(MAGIC):
        from legacy.ai2d import Doc
        split_at=data.find(b'\n',0,65537)
        require(split_at>0,'legacy framing')
        h=json.loads(data[:split_at].decode('utf8'),object_pairs_hook=unique)
        require(type(h.get('size'))is list and len(h['size'])==2 and all(type(n)is int and 1<=n<=8192 for n in h['size']),'legacy geometry')
        d=Doc.unpack(data)
        w,h=d.original.size
        meta=dict(version='0.3',profile='RGBA',width=w,height=h,labels=[r['label'] for r in d.rows],
                  mask_sha256=sha(d.owner).hex(),bytes=len(data),verified='full')
        result=Decoded(meta,Image.fromarray(d.canvas).convert('RGBA').tobytes(),d.owner,d.base)
        result.legacy=d
        return result
    meta=directory(data,len(data))
    w,h=meta['width'],meta['height']
    blocks=[]
    for desc in meta['blocks']:
        v=data[desc['offset']:desc['offset']+desc['size']]
        require(sha(v).hex()==desc['sha256'],'block integrity')
        blocks.append(v)
    mask=None
    if len(blocks)>1:
        mask=owner(blocks[1],w,h,len(meta['labels']))
        require(sha(mask).hex()==meta['mask_sha256'],'semantic digest')
    kind=meta['profile']
    if kind.startswith('M5P3'):
        raw=material(blocks[0],kind.endswith('-4'))
    elif kind=='RGBA':
        raw=blocks[0]
        if mask is not None:
            require(not np.any((np.frombuffer(raw,'u1')[3::4]==0)&(mask.ravel()!=0)),'transparent lock')
    else:
        raw=aperture(blocks[0],meta)
    meta['verified']='full'
    return Decoded(meta,raw,mask,sha(data).hex())

def split(meta,raw):
    w,h=meta['width'],meta['height']
    area=w*h
    b=np.frombuffer(raw,'u1')
    result={}
    kind=meta['profile']
    if kind=='RGBA':
        result['albedo']=b.reshape(h,w,4)
    elif kind.startswith('M5P3'):
        result['height']=b[:2*area].view('<u2').reshape(h,w)
        planes=b[2*area:].reshape(-1,h,w)
        if kind=='M5P3-5':result['albedo']=planes[:3].transpose(1,2,0)
        result['normal_gl']=planes[-5:-2].transpose(1,2,0)
        result['ao']=planes[-2]
        result['roughness']=planes[-1]
    else:
        for name,depth,v in zip(('height','ao'),('h_bits','ao_bits'),b.view('<u2').reshape(2,h,w)):
            result[name]=v.astype('u1') if meta[depth]==8 else v
    return result

def output(frame,dest,raw=False):
    dest=Path(dest)
    dest.mkdir(exist_ok=False)
    for name,plane in frame.channels().items():
        with (dest/(name+'.png')).open('xb')as out:
            Image.fromarray(plane).save(out,'PNG')
    if frame.owner is not None:
        with (dest/'ownership.png').open('xb')as out:Image.fromarray(frame.owner).save(out,'PNG')
    if raw:
        with (dest/'pixels.bin').open('xb')as out:out.write(frame.raw)

