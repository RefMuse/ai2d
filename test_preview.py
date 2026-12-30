"""An original synthetic fixture. No bundled photographs or external weights."""
from pathlib import Path
from ai2d import Doc, Image, np, io, j, json, need
ROOT=Path(__file__).resolve().parent

def fixture():
    y,x=np.indices((192,320))
    mask=np.zeros(x.shape,'B')
    mask[(x-94)**2+(y-96)**2<57**2]=1
    mask[(abs(x-224)+abs(y-96))<64]=2
    rgb=np.array([[24,34,48],[240,158,48],[58,190,156]],'B')[mask]
    buf=io.BytesIO()
    Image.fromarray(rgb).save(buf,'PNG')
    return Doc(buf.getvalue(),mask,[dict(id=1,label='sun',source='synthetic'),dict(id=2,label='kite',source='synthetic')])

def reject(fn):
    try:fn()
    except ValueError:return
    raise AssertionError('expected rejection')

def test_roundtrip():
    raw=(ROOT/'shapes.ai2d').read_bytes()
    d=Doc.unpack(raw)
    need(np.array_equal(d.owner,fixture().owner),'mask')
    patch=json.loads((ROOT/'blue.json').read_bytes())
    d.execute(patch)
    need(d.metrics()['changed']==int((d.owner==2).sum()) and not d.metrics()['outside'],'spill')
    edited=d.pack()
    need(np.array_equal(Doc.unpack(edited).canvas,d.canvas),'replay')
    reject(lambda:d.execute(patch))
    reject(lambda:Doc.unpack(raw[:-1]))
    reject(lambda:Doc.unpack(raw[:-1]+bytes([raw[-1]^1])))
    d.undo()
    need(np.array_equal(d.canvas,np.asarray(d.original)),'undo')
    reject(lambda:d.execute(dict(revision=d.revision,edits=[dict(patch['edits'][0],id=0)])))
    d.redo()
    need(d.pack()==edited,'redo')
    print('PASS',d.metrics())
if __name__=='__main__':test_roundtrip()
