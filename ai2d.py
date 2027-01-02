"""RefMuse AI2D 0.3 preview. Standalone object-mask profile."""
from pathlib import Path
import io,json,re,zlib,hashlib,argparse
import numpy as np
from PIL import Image, ImageOps
def sha(raw): return hashlib.sha256(raw).hexdigest()
def need(v,msg):
    if not v: raise ValueError(msg)

FORMAT='ai2d-lab/0.3'
MAX_PIXELS=4096**2
MAX_SOURCE=40*1024**2
MAX_DOC=60*1024**2
MAX_HEAD=65536
MAX_STEPS=48

def j(x):
    return json.dumps(x,ensure_ascii=False,separators=(',',':'),sort_keys=True,allow_nan=False).encode()
def read(path,limit=MAX_DOC):
    with Path(path).open('rb') as f:b=f.read(limit+1)
    need(0<len(b)<=limit,'文件为空或过大')
    return b
def decode(data):
    need(len(data)<=MAX_SOURCE,'源图过大')
    with Image.open(io.BytesIO(data),formats=('PNG','JPEG','WEBP')) as im:
        w,h=im.size
        need(0<w*h<=MAX_PIXELS and max(w,h)<=8192 and getattr(im,'n_frames',1)==1,'仅支持不超过 16777216 像素的静态图片')
        need(im.mode in ('L','LA','P','RGB','RGBA'),'仅支持 8 位图，不能把高度或浮点贴图当作 RGB 处理')
        # Even RGB16 PNG can be exposed as RGB8 by Pillow.
        if im.format=='PNG':need(data[24]<=8,'不自动降位深')
        out=ImageOps.exif_transpose(im)
        return out.convert('RGBA' if 'A' in out.getbands() or 'transparency' in out.info else 'RGB')
def bounded_inflate(data,size):
    obj=zlib.decompressobj()
    raw=obj.decompress(data,size+1)
    need(len(raw)==size and obj.eof and not obj.unused_data and not obj.unconsumed_tail,'对象图解码失败')
    return raw
def describe(owner,rows):
    result=[]
    for row in rows:
        mask=owner==row['id']
        xs=mask.sum(0);ys=mask.sum(1)
        area=int(xs.sum());need(area>0,'空对象')
        x=np.flatnonzero(xs);y=np.flatnonzero(ys)
        box=[int(x[0]),int(y[0]),int(x[-1])+1,int(y[-1])+1]
        center=[round(float(v@np.arange(v.size)/area),2) for v in (xs,ys)]
        result.append(dict(**row,box=box,center=center,area=area))
    return result
def apply_one(img,owner,p):
    # Process selected pixels in bands so 4K textures don't require large float copies.
    mix=p['amount']/100
    for start in range(0,len(img),192):
        select=owner[start:start+192]==p['id']
        if not select.any():continue
        band=img[start:start+192,:,:3]
        s=band[select].astype('float64')
        l=(s[:,0]*.2126+s[:,1]*.7152+s[:,2]*.0722)[:,None]
        if p['op']=='tint':
            target=np.array(list(bytes.fromhex(p['value'])),float)
            t=target@[.2126,.7152,.0722]
            a=np.minimum(1,l/max(t,.00001))
            b=np.maximum(0,(l-t)/max(255-t,.00001))
            dest=a*(1-b)*target+255*b
            if p.get('style')=='pigment112':
                # A fixed reference tone for worn stone. Preserve within-stroke
                # relief, while mapping mid-tones to the chosen pigment.
                dest=np.where(l<=112,l/112*target,target+(l-112)/143*(255-target))
            elif p.get('style')!='legacy' and np.ptp(target)==0:
                dest=np.where(l<128,l/128*t,t+(l-128)/127*(255-t))
        elif p['op']=='lighten':dest=255
        elif p['op']=='darken':dest=0
        else:dest=l
        band[select]=np.rint(np.clip(s+mix*(dest-s),0,255)).astype('uint8')
def validate(steps,ids):
    need(type(steps)==list and len(steps)<=MAX_STEPS,'操作历史过长')
    for group in steps:
        need(type(group)==list and 1<=len(group)<=len(ids),'补丁组无效')
        seen=set()
        for p in group:
            need(type(p)==dict and set(p) in ({'id','op','amount','value'},{'id','op','amount','value','style'}),'补丁字段无效')
            need(p.get('style','legacy')=='legacy' or (p.get('style')=='pigment112' and p['op']=='tint'),'未知风格')
            n=p['id'];amount=p['amount']
            need(type(n)==int and n in ids and n not in seen,'补丁对象无效')
            seen.add(n)
            need(type(amount)==int and 1<=amount<=100,'补丁强度越界')
            need(p['op'] in ('lighten','darken','desaturate','tint'),'未知补丁操作')
            if p['op']=='tint':need(isinstance(p['value'],str) and re.fullmatch('[0-9A-F]{6}',p['value']),'颜色无效')
            else:need(p['value'] is None,'非颜色操作携带了颜色')
def compact(raw):
    enc=zlib.compress(raw,6)
    return ('zlib',enc) if len(enc)<len(raw) else ('raw',raw)
def checked_rows(rows):
    need(type(rows)==list and len(rows)<=60,'区域数无效')
    for i,row in enumerate(rows,1):
        need(type(row)==dict and type(row.get('id'))==int and row['id']==i,'对象编号无效')
        need(set(row)<={'id','label','en','score','thing','source','review','disputed','part'},'未知对象字段')
        for k in ('label','en','source','part'):
            if k in row:need(isinstance(row[k],str) and re.fullmatch(r'[\w /.-]{1,64}',row[k]),'对象字段无效')
        need(row.get('label') and row.get('source'),'缺少对象标签或来源')
        if 'score' in row:need(type(row['score']) in (float,int) and 0<=row['score']<=1,'分数越界')
        need(type(row.get('disputed',False))==bool,'复核状态无效')
        if 'review' in row:
            r=row['review']
            need(type(r)==dict and type(r.get('top'))==list and len(r['top'])==3 and all(type(t)==str and re.fullmatch(r'[\w -]{1,48}',t) for t in r['top']),'复核结果无效')
            need(row['disputed']==(r['top'][0]!=row['label']),'复核状态不一致')
def _strict(pairs):
    out={}
    for k,v in pairs:
        need(k not in out,'重复字段');out[k]=v
    return out

class Doc:
    def __init__(self,source,owner,rows,asset=None,steps=None):
        need(asset is None,'unsupported binding')
        self.source=source;self.original=decode(source)
        checked_rows(rows)
        need(owner.shape==self.original.size[::-1] and owner.dtype==np.uint8 and owner.max()<=len(rows),'对象图与源图不匹配')
        if self.original.mode=='RGBA':need(not np.any((np.asarray(self.original)[:,:,3]==0)&(owner!=0)),'透明区被覆盖')
        self.owner=owner.copy()
        self.owner.flags.writeable=False
        self.rows=rows
        self.objects=describe(owner,rows)
        self.asset=asset
        self.steps=steps if steps is not None else []
        self.redo_stack=[]
        validate(self.steps,self.ids)
        # Stable object identity protects both semantic labels and pixel ownership.
        self.base=sha(j([FORMAT,sha(source),sha(owner.tobytes()),rows,asset]))
        self.canvas=np.array(self.original)
        self.replay()
    @property
    def ids(self):return set(range(1,len(self.rows)+1))
    @property
    def revision(self):return sha(j([self.base,self.steps]))
    def summary(self):
        return dict(format=FORMAT,base=self.base,revision=self.revision,size=list(self.original.size),
                    objects=self.objects,locked=int((self.owner==0).sum()),steps=len(self.steps),asset=self.asset,
                    allowed={'tint':'RRGGBB','lighten':None,'darken':None,'desaturate':None,'amount':[1,100]})
    def execute(self,patch):
        need(type(patch)==dict and set(patch)=={'revision','edits'} and patch['revision']==self.revision,'图像版本已变化，拒绝旧补丁')
        fresh=json.loads(j(patch['edits']))
        validate(self.steps+[fresh],self.ids)
        img=self.canvas.copy()
        for p in fresh:apply_one(img,self.owner,p)
        need(not np.array_equal(img,self.canvas),'本次操作不会改变像素')
        self.steps.append(fresh);self.canvas=img;self.redo_stack.clear()
        return patch
    def replay(self):
        self.canvas=np.array(self.original)
        for g in self.steps:
            for p in g:apply_one(self.canvas,self.owner,p)
    def undo(self):
        need(self.steps,'已经是原图');self.redo_stack.append(self.steps.pop());self.replay()
    def redo(self):
        need(self.redo_stack,'没有可重做的操作');g=self.redo_stack.pop()
        for p in g:apply_one(self.canvas,self.owner,p)
        self.steps.append(g)
    def metrics(self):
        diff=np.any(self.canvas!=np.asarray(self.original),axis=2)
        allowed={p['id'] for g in self.steps for p in g}
        amounts=np.bincount(self.owner[diff],minlength=len(self.rows)+1)
        return dict(changed=int(diff.sum()),outside=sum(int(n) for k,n in enumerate(amounts) if k not in allowed),
                    by_region=amounts.tolist(),rgb_sha=sha(self.canvas.tobytes()))
    def pack(self):
        codec,data=compact(self.owner.tobytes())
        header=dict(format=FORMAT,sourceBytes=len(self.source),maskBytes=len(data),size=list(self.original.size),
                    codec=codec,rows=self.rows,asset=self.asset,base=self.base,steps=self.steps)
        header['digest']=sha(j(header)+self.source+data)
        head=j(header)
        need(len(head)<=MAX_HEAD,'头部超出预算')
        return head+b'\n'+self.source+data
    @classmethod
    def unpack(cls,raw):
        need(len(raw)<=MAX_DOC,'文档过大')
        split=raw.find(b'\n',0,MAX_HEAD+1)
        need(split>0,'文件头无效')
        h=json.loads(raw[:split],object_pairs_hook=_strict)
        need(type(h)==dict,'文件头无效')
        body=raw[split+1:]
        n=h['sourceBytes'];m=h['maskBytes']
        need(type(n)==int and 0<n<=MAX_SOURCE and type(m)==int and 0<m<=MAX_PIXELS+65536 and n+m==len(body),'文件长度不匹配')

        need(h.get('format')==FORMAT,'不兼容的格式版本')
        digest=h.pop('digest')
        need(digest==sha(j(h)+body),'文档校验失败')
        need(set(h)=={'format','sourceBytes','maskBytes','size','codec','rows','asset','base','steps'},'文件头字段异常')
        w,t=decode(body[:n]).size
        need([w,t]==h['size'] and h['codec'] in ('zlib','raw'),'尺寸或编码不匹配')
        a=h['asset']
        need(a is None,'standalone profile requires null asset')
        need(type(w)==type(t)==int and h['steps'] is not None,'invalid header')
        owner=bounded_inflate(body[n:],w*t) if h['codec']=='zlib' else body[n:]
        need(len(owner)==w*t,'wrong mask size')
        doc=cls(body[:n],np.frombuffer(owner,np.uint8).reshape(t,w),h['rows'],a,h['steps'])
        need(doc.base==h['base'],'基础图层校验失败')
        return doc


def inspect_v04_binary(raw):
    import struct
    need(len(raw)>=96 and raw[:8]==b'AI2D\x04\r\n\x1a','invalid v0.4 signature')
    base_len,dir_end,w,h,ptype,n_blocks,k_labels=struct.unpack_from('<IIHHBBB',raw,8)
    need(dir_end==96+48*n_blocks+64*k_labels and dir_end<=base_len<=len(raw),'invalid v0.4 directory')
    need(hashlib.sha256(raw[:32]+raw[64:dir_end]).digest()==raw[32:64],'v0.4 directory hash mismatch')
    blocks={}
    for i in range(n_blocks):
        off=96+i*48
        tag=raw[off:off+4].decode('ascii','replace')
        b_off,b_len,_=struct.unpack_from('<III',raw,off+4)
        b_sha=raw[off+16:off+48]
        b_slice=raw[b_off:b_off+b_len]
        need(hashlib.sha256(b_slice).digest()==b_sha,f'v0.4 block {tag} hash mismatch')
        blocks[tag]=b_slice
    header=None
    if 'ACGD' in blocks:
        acgd=blocks['ACGD']
        j_len=struct.unpack_from('<I',acgd,4)[0]
        header=json.loads(acgd[8:8+j_len].decode('utf-8'))
    rev=(len(raw)-base_len)//180
    return dict(format='ai2d-v0.4.0-preview',size=[w,h],primary_type=ptype,blocks=list(blocks.keys()),
                labels=k_labels,rev=rev,sha256=sha(raw),
                ai_copyright_guard=header.get('ai_copyright_guard') if header else None)

def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('document')
    group=cli.add_mutually_exclusive_group()
    group.add_argument('--patch')
    group.add_argument('--undo',action='store_true')
    cli.add_argument('--out')
    cli.add_argument('--png')
    a=cli.parse_args()
    raw=read(a.document)
    if raw.startswith(b'AI2D\x04\r\n\x1a') and not a.patch and not a.undo and not a.out and not a.png:
        print(json.dumps(inspect_v04_binary(raw),ensure_ascii=False,indent=2))
        return
    doc=Doc.unpack(raw)
    if a.patch:doc.execute(json.loads(read(a.patch,16384),object_pairs_hook=_strict))
    if a.undo:doc.undo()
    if a.out:
        payload=doc.pack()
        with open(a.out,'xb') as f:f.write(payload)
    if a.png:
        with open(a.png,'xb') as f:Image.fromarray(doc.canvas).save(f,format='PNG')
    print(json.dumps(doc.summary(),ensure_ascii=False,indent=2))
if __name__=='__main__':main()
