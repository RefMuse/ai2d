"""Negative corpus for the local reference reader. Never writes into the release."""
from pathlib import Path
from hashlib import sha256
import json, struct
ROOT=Path(__file__).resolve().parents[1]
def digest(b):return sha256(b).digest()
def word(b,i):return struct.unpack_from('<I',b,i)[0]
def reseal(x):
    end=word(x,12)
    x[32:64]=digest(x[:32]+x[64:end])
    return bytes(x)
def payload(x,i=0):
    p=96+48*i
    start,size=word(x,p+4),word(x,p+8)
    x[p+16:p+48]=digest(x[start:start+size])
    return reseal(x)
def change(data,pos,v,n=1):
    out=bytearray(data)
    out[pos:pos+n]=v.to_bytes(n,'little')
    return out
def cases():
    examples=ROOT/'examples'
    b=(examples/'tokens.ai2d').read_bytes()
    for size in [0,1,7,32,95,96,143,192,383,384,len(b)-1]:
        yield 'truncated-'+str(size),b[:size]
    yield 'trailing',b+b'\0'
    for j in [0,4,7,8,12,32,63,77,110,175,192,384,len(b)-1]:
        yield 'corruption-'+str(j),bytes(change(b,j,b[j]^1))
    for name,i,v,n in [
        ('zero-width',16,0,2),('height-limit',18,4097,2),('area-mismatch',18,127,2),
        ('profile',20,7,1),('count',21,3,1),('label-count',22,61,1),
        ('header-field',23,1,1),('reserved',31,1,1),('plane-digest',64,b[64]^1,1),
        ('role',96,120,1),('offset',100,385,4),('extent',104,0xffffffff,4),
        ('section-flags',108,1,1),('mask-tag',144,82,1),('overlap',148,386,4),
        ('zero-block',152,0,4),('tail',152,word(b,152)-1,4),('mask-flags',156,255,1),
        ('label-id',192,2,1),('empty-label',193,0,1),('overlong-label',193,61,1),
        ('label-flags',194,3,1),('control-character',196,9,1),('broken-utf8',197,233,1),('lead-space',196,32,1),('tag',196,60,1),('quote',196,34,1),
        ('padding',255,1,1),('second-id',256,1,1)]:
        yield name,reseal(change(b,i,v,n))
    x=bytearray(b);x[257:320]=b[193:256]
    yield 'duplicate-label',reseal(x)
    yield 'alpha-lock',payload(change(b,384+4*(48*192+47)+3,0))
    for name,i,v in [('q-magic',0,0),('q-width',4,95),('q-height',6,23),('q-labels',8,2),
                     ('q-context',9,12),('q-constant',9,3),('q-padding',word(b,152)-1,1)]:
        yield name,payload(change(b,word(b,148)+i,v),1)
    m=(examples/'bamboo.ai2d').read_bytes()
    a=word(m,100);end=a+word(m,104)
    yield 'inner-integrity',payload(change(m,a+512,m[a+512]^1))
    for name,j,v,n in [
        ('material-signature',3,0,1),('fixed-head',4,511,2),('material-side',6,1024,2),
        ('grid',9,11,1),('class-limit',15,4,1),('class-empty',15,0,1),('ANS-table',16,527,4),
        ('token-extent',44,1048577,4),('x-gain',52,721,2),('y-gain',54,0,2),
        ('predictor-flags',57,64,1),('extension',58,1,1),('inner-size',60,42,4),
        ('class-tone',106,97,1),('unbound-tone',107,55,1),('unused-basis',179,4,1),
        ('roughness-limit',256,71,1),('coupling',272,97,1),('skew',288,29,1),
        ('rank',340,4194305,3),('reserved-field',367,1,1),('bad-slope',462,65,1),
        ('impulse',474,33,1),('filter-switch',475,2,1),('kernel',476,3,1),
        ('normal-radius',477,17,1),('roughness-radius',478,3,1),('selector',479,4,1),
        ('frequency',512,4097,2),('ANS-state',1024,0,4),('lock',400,m[a+400]^1,1),
        ('sum',304,m[a+304]^1,1)]:
        x=change(m,a+j,v,n);x[a+480:a+512]=digest(x[a:a+480]+x[a+512:end])
        yield name,payload(x)
    f=(examples/'bamboo-physical.ai2d').read_bytes()
    a=word(f,100);end=a+word(f,104)
    for name,j,v in [('unexpected-color',304,1),('omitted-length',20,5),('physical-switch',479,7),
                     ('omitted-grid',10,7),('physical-gain',56,1),('missing-macro',16,1)]:
        x=change(f,a+j,v);x[a+480:a+512]=digest(x[a:a+480]+x[a+512:end])
        yield name,payload(x)
    f=(examples/'hra6.ai2d').read_bytes()
    a=word(f,100);end=a+word(f,104);z=a+80+word(f,a+8)
    for name,j in [('ha-header',16),('ha-payload',48),('ha-magic',0),('ha-size',8)]:
        yield name,payload(change(f,a+j,f[a+j]^1))
    for name,before,after in [
        ('inner-width',b'"w":192',b'"w":193'),('kernel-id',b'h6q14',b'h6q15'),
        ('ha-codec',b'ans12x4',b'ans12x5'),('unit',b'"m"',b'"x"'),
        ('profile-mix',b'"HRA"',b'"APX"'),('bad-bits',b'"h_bits":16',b'"h_bits":15'),
        ('bad-lut',b'"res_bits":6',b'"res_bits":5'),('version',b'ha_map_v1',b'ha_map_v2'),
        ('bad-repeat',b'repeat',b'mirror'),('integer',b'"h":128',b'"h":1e2')]:
        x=bytearray(f);old=x[a+80:z];assert before in old and len(before)==len(after)
        x[a+80:z]=old.replace(before,after,1);x[a+16:a+48]=digest(x[a+80:z])
        yield name,payload(x)
    x=change(f,z,4097,2);x[a+48:a+80]=digest(x[z:end]);yield 'ha-frequencies',payload(x)
    legacy=(ROOT/'legacy/shapes.ai2d').read_bytes()
    yield 'legacy-short',legacy[:-1]
    yield 'legacy-extra',legacy+b'!'
    yield 'legacy-duplicate',b'{"asset":null,'+legacy[1:]
    yield 'legacy-source',bytes(change(legacy,legacy.index(b'\n')+1,42))
    yield 'legacy-mask',bytes(change(legacy,len(legacy)-1,legacy[-1]^1))
    header,body=legacy.split(b'\n',1)
    js=lambda d:json.dumps(d,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
    for tag,k,v in [('codec','codec','external'),('binding','asset','url'),('no-steps','steps',None),
                    ('shape','size',[999999,999999]),('locked','steps',[[dict(id=0,op='darken',value=None,amount=10)]]),
                    ('legacy-bool','steps',[[dict(id=True,op='lighten',value=None,amount=10)]])]:
        h=json.loads(header);h[k]=v;del h['digest'];h['digest']=sha256(js(h)+body).hexdigest()
        yield 'legacy-'+tag,js(h)+b'\n'+body

