"""Run after build.py. Optional Rust verification uses a prebuilt local executable."""
import argparse,sys,tempfile,subprocess,json,os
from pathlib import Path
from cases import ROOT,cases
sys.path.insert(0,str(ROOT))
from reader import decode,read,output
from catalog import peek,sha,unique
from edits import Session
from PIL import Image
import numpy as np

def check(v,reason):
    if not v:raise AssertionError(reason)
def reject(fn,label):
    try:fn()
    except (ValueError,KeyError,TypeError,OverflowError,IndexError):return
    raise AssertionError('accepted '+label)
def native(cmd):
    return subprocess.run(cmd,capture_output=True,timeout=30,creationflags=0x08000000 if os.name=='nt' else 0)
def negative(rust=None):
    count=0
    with tempfile.TemporaryDirectory()as folder:
        p=Path(folder)/'case.ai2d'
        for name,b in cases():
            reject(lambda:decode(b),name)
            if rust:
                p.write_bytes(b)
                r=native([rust,'verify',p])
                check(r.returncode==1 and b'panicked' not in r.stderr and not r.stdout,'Rust failed '+name+' '+repr(r.stderr[:80]))
            count+=1
    check(count>40,'negative corpus')
    return count
def positive(rust=None):
    cnt=0;planes=0
    with tempfile.TemporaryDirectory()as folder:
        for p in [ROOT/'legacy/shapes.ai2d',*sorted((ROOT/'examples').glob('*.ai2d'))]:
            d=decode(read(p))
            check(peek(p)['labels']==d.meta['labels'],'peek')
            dest=Path(folder)/p.stem
            output(d,dest)
            if rust:
                rd=Path(folder)/(p.stem+'-rs')
                r=native([rust,'unpack',p,rd])
                check(r.returncode==0 and (rd/'pixels.bin').read_bytes()==d.raw,'Rust readback')
            ch=d.channels()
            if d.owner is not None:ch['ownership']=d.owner
            for key,a in ch.items():
                for target in ([dest,rd]if rust else [dest]):
                    with Image.open(target/(key+'.png'))as src:
                        b=np.asarray(src)
                        check(b.dtype==a.dtype and np.array_equal(b,a),'PNG '+p.name+' '+key)
                planes+=1
            if p.stem=='bamboo':full=d.raw
            if p.stem=='bamboo-physical':physical=d.raw
            cnt+=1
        n=2048**2
        check(full[:2*n]+full[5*n:]==physical,'physical mismatch')
    return cnt,planes
def editing():
    d=decode(read(ROOT/'examples/tokens.ai2d'));s=Session(d)
    p=json.loads(read(ROOT/'examples/cobalt.json'))
    orig=d.channels()['albedo']
    s.apply(p)
    changed=s.current.channels()['albedo']
    diff=(changed!=orig).any(2)
    check(np.array_equal(diff,d.owner==2) and np.array_equal(orig[:,:,3],changed[:,:,3]),'mask or alpha drift')
    log=json.loads(s.serialize())
    reread=Session(d,log)
    check(reread.current.raw==s.current.raw,'edit replay')
    rev=s.revision
    reject(lambda:s.apply(p),'stale patch')
    reject(lambda:Session(d,{**log,'base':'0'*64}),'wrong asset')
    reject(lambda:Session(d,{**log,'groups':[]}),'wrong history digest')
    reject(lambda:json.loads('{"op":0,"op":1}',object_pairs_hook=unique),'duplicate key')
    bad=[{'id':0},{'id':4},{'id':True},{'op':'delete'},{'op':'roughness'},{'amount':0},{'amount':101},
         {'amount':True},{'amount':2.5},{'value':'FF'},{'value':'ff0000'},{'value':0},{'extra':0}]
    e=p['edits'][0]
    for g in [[],[e,e]]+[[e,{**e,'id':3,**z}]for z in bad]:
        reject(lambda:s.apply(dict(revision=rev,edits=g)),repr(g))
        check(rev==s.revision and s.current.raw==reread.current.raw,'nonatomic edit')
    s.undo()
    check(s.current.raw==d.raw and s.revision==p['revision'],'exact undo')
    reject(s.undo,'undo past original')
    for name in ['hra6','ha16','apx','bamboo-physical']:
        obj=decode(read(ROOT/'examples'/(name+'.ai2d')))
        sess=Session(obj)
        sess.apply(dict(revision=sess.revision,edits=[dict(id=1,op='ao',amount=39,value=0)]))
        for key,a in obj.channels().items():
            b=sess.current.channels()[key]
            if key!='ao':check(np.array_equal(a,b),'cross-channel change')
            else:check(np.array_equal(a[obj.owner!=1],b[obj.owner!=1]),'owner spill')
        sess.undo()
        check(sess.current.raw==obj.raw,'scalar undo')
    old=read(ROOT/'legacy/shapes.ai2d');s=Session(decode(old))
    s.apply(json.loads(read(ROOT/'legacy/blue.json')))
    check(decode(s.serialize()).raw==s.current.raw,'v0.3 replay')
    s.undo()
    check(s.serialize()==old,'v0.3 exact undo')
    return int(diff.sum())
if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--rust',type=Path)
    args=ap.parse_args()
    print(json.dumps(dict(rejected=negative(args.rust),verified_and_planes=positive(args.rust),edit_pixels=editing())))

