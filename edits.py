"""Reversible, revision-bound edit sidecars. The source file remains immutable."""
import re,json
from PIL import Image
import numpy as np
from catalog import require,sha
from reader import Decoded

def canonical(value):
    return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf8')

def operations(frame):
    kind=frame.meta['profile']
    if not frame.meta['labels']:return []
    if frame.legacy:return ['tint','lighten','darken','desaturate']
    return {'RGBA':['tint'],'M5P3-5':['tint','roughness','ao'],'M5P3-4':['roughness','ao']}.get(kind,['ao'])

def validate(frame,group):
    k=len(frame.meta['labels'])
    require(type(group)is list and 1<=len(group)<=k,'edit group length')
    seen=set()
    for op in group:
        require(type(op)is dict and set(op)=={'id','op','value','amount'},'unknown operation fields')
        i,amt,key,t=op['id'],op['amount'],op['op'],op['value']
        require(type(i)is int and 1<=i<=k and i not in seen,'unknown or duplicate owner')
        seen.add(i)
        require(type(amt)is int and 1<=amt<=100 and key in operations(frame),'operation or amount')
        if key=='tint':
            require(type(t)is str and re.fullmatch('[0-9A-F]{6}',t),'use uppercase RRGGBB')
        else:
            bits=frame.meta.get('ao_bits',8) if key=='ao' else 8
            require(type(t)is int and 0<=t<1<<bits,'sample code out of range')

def replay(frame,groups):
    require(type(groups)is list and len(groups)<=48 and len(canonical(groups))<=262144,'history limit')
    for g in groups:validate(frame,g)
    if not groups:return frame.raw
    require(frame.owner is not None,'locked')
    data=bytearray(frame.raw)
    w,h=frame.meta['width'],frame.meta['height']
    kind=frame.meta['profile']
    n=w*h
    def change(mask,view,t,amt):
        values=view[mask]
        new=((values.astype('u4')*(100-amt)+t*amt+50)//100).astype(view.dtype)
        same=np.array_equal(new,values)
        view[mask]=new
        return not same
    for group in groups:
        changed=False
        for op in group:
            key,t,amt=op['op'],op['value'],op['amount']
            sel=frame.owner.ravel()==op['id']
            if key=='tint':
                rgb=np.frombuffer(data,'u1').reshape(n,4)[:,:3] if kind=='RGBA' else np.frombuffer(data,'u1',3*n,2*n).reshape(3,n).T
                changed|=change(sel,rgb,np.array(list(bytes.fromhex(t)),dtype='u4'),amt)
            elif kind.startswith('M5P3'):
                start=len(data)-(n if key=='roughness' else 2*n)
                changed|=change(sel,np.frombuffer(data,'u1',n,start),t,amt)
            else:
                changed|=change(sel,np.frombuffer(data,'<u2',n,2*n),t,amt)
        require(changed,'no change')
    return bytes(data)

class Session:
    def __init__(self,source,log=None):
        self.original=source
        self.groups=[]
        self.current=source
        if log is not None:
            require(source.legacy is None,'legacy history is embedded')
            require(type(log)is dict and set(log)=={'format','base','groups','revision'} and log['format']=='ai2d-edits/0.4' and log['base']==source.base,'wrong log or base')
            groups=log['groups']
            require(log['revision']==sha(canonical([source.base,groups])).hex(),'log integrity')
            self._set(groups)
    @property
    def revision(self):
        if self.original.legacy:return self.original.legacy.revision
        return sha(canonical([self.original.base,self.groups])).hex()
    def _set(self,groups):
        f=self.original
        clean=json.loads(canonical(groups))
        raw=replay(f,clean)
        self.current=Decoded(f.meta,raw,f.owner,f.base)
        self.groups=clean
    def _refresh(self):
        self.current.raw=Image.fromarray(self.original.legacy.canvas).convert('RGBA').tobytes()
    def apply(self,p):
        require(type(p)is dict and set(p)=={'revision','edits'} and p['revision']==self.revision,'stale or malformed patch')
        if self.original.legacy:
            self.original.legacy.execute(p)
            self._refresh()
        else:self._set(self.groups+[p['edits']])
    def undo(self):
        if self.original.legacy:
            self.original.legacy.undo()
            self._refresh()
        else:
            require(self.groups,'already at base')
            self._set(self.groups[:-1])
    def serialize(self):
        if self.original.legacy:return self.original.legacy.pack()
        return canonical(dict(format='ai2d-edits/0.4',base=self.original.base,groups=self.groups,revision=self.revision))+b'\n'

