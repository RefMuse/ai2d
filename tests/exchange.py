"""Check patch interchange and undo on every v0.4 profile. Prints portable receipts."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from edits import Session, canonical
from reader import read, decode

def check(ok, why):
    if not ok:
        raise AssertionError(why)

def digest(b):
    return hashlib.sha256(b).hexdigest()

def native(rust, args, expected=0):
    p = subprocess.run([rust,'edit',*args], timeout=45, capture_output=True,
                       creationflags=0x08000000 if os.name=='nt' else 0)
    check(p.returncode==expected and b'panicked' not in p.stderr, str(p.stderr[:200]))

def probe(file, rust):
    d = decode(read(file))
    check(not d.legacy and d.owner is not None, 'requires editable v0.4 input')
    kind = d.meta['profile']
    base = Session(d)
    original, v0 = d.raw, base.revision
    role = 2 if len(d.meta['labels'])>=2 else 1
    if kind in ('RGBA','M5P3-5'):
        op, value, name = 'tint', '466DB7', 'albedo'
    elif kind=='M5P3-4':
        op, value, name = 'roughness', 172, 'roughness'
    else:
        op, value, name = 'ao', (49157 if d.meta['ao_bits']==16 else 130), 'ao'
    patch = dict(revision=v0, edits=[dict(id=role, op=op, amount=75, value=value)])
    base.apply(patch)
    before, after = d.channels(), base.current.channels()
    changed = np.zeros(d.owner.shape, bool)
    for key in before:
        x, y = before[key], after[key]
        if key!=name:
            check(np.array_equal(x,y), 'other channel changed')
        else:
            if x.ndim==3 and x.shape[2]==4:
                check(np.array_equal(x[...,3],y[...,3]), 'alpha changed')
            changed |= np.any(x!=y,axis=2) if x.ndim==3 else x!=y
    count = int(changed.sum())
    check(count and not np.any(changed & (d.owner!=role)), 'wrong region')
    log = base.serialize()
    edited = base.current.raw
    receipt = dict(labels=d.meta['labels'], original=digest(original), pixels=count, role=role,
                   sha=digest(edited), patch=patch, log=json.loads(log), log_hash=digest(log))
    replay = Session(d, json.loads(log))
    check(replay.current.raw==edited, 'Python log replay')
    replay.undo()
    check(replay.current.raw==original and replay.revision==v0, 'Python undo')
    if rust:
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            p = root/'one.json'
            p.write_bytes(canonical(patch))
            a, b = root/'first', root/'undo'
            native(rust, [file,a,'--patch',p])
            check((a/'edits.json').read_bytes()==log and (a/'pixels.bin').read_bytes()==edited, 'Rust patch')
            q = root/'python.json'
            q.write_bytes(log)
            native(rust, [file,b,'--log',q,'--undo'])
            check((b/'pixels.bin').read_bytes()==original and (b/'edits.json').read_bytes()==replay.serialize(), 'Rust undo')
            if kind=='RGBA':
                stale = root/'stale'
                native(rust,[file,stale,'--log',q,'--patch',p],1)
                check(not stale.exists(), 'stale edit created files')
                for edits in ([patch['edits'][0]]*2, [dict(patch['edits'][0],id=0)], [dict(patch['edits'][0],amount=101)]):
                    p.write_bytes(canonical(dict(patch,edits=edits)))
                    native(rust,[file,stale,'--patch',p],1)
                    check(not stale.exists(),'bad edit created files')
    return receipt

if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--rust',type=Path)
    ap.add_argument('documents',nargs='*',type=Path)
    a=ap.parse_args()
    for f in a.documents or sorted((ROOT/'examples').glob('*.ai2d')):
        print(json.dumps({f.name:probe(f,a.rust)},separators=(',',':')),flush=True)

