"""Local AI2D CLI. Use catalog.py for metadata-only reads with no image libraries."""
import argparse
from pathlib import Path
import json,sys
from catalog import unique,require

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('file',type=Path)
    p.add_argument('--peek',action='store_true')
    p.add_argument('--log',type=Path,help='optional v0.4 edit sidecar')
    action=p.add_mutually_exclusive_group()
    action.add_argument('--patch',type=Path)
    action.add_argument('--undo',action='store_true')
    p.add_argument('--save',type=Path,help='new v0.4 edit sidecar or v0.3 document')
    p.add_argument('--out',type=Path,help='new PNG output directory')
    p.add_argument('--raw',action='store_true',help='include pixels.bin in the output directory')
    a=p.parse_args()
    if a.peek:
        require(not(a.log or a.patch or a.undo or a.save or a.out or a.raw),'peek is read-only')
        from catalog import peek
        print(json.dumps(peek(a.file)))
        return
    from reader import read,decode,output
    from edits import Session,operations
    require(not a.raw or a.out,'--raw requires --out')
    def obj(path,n):
        data=read(path,n)
        require(data.isascii() and b'\\' not in data,'ASCII edit JSON without escapes required')
        def nonnegative(s):
            require(not s.startswith('-'),'unsigned edit numbers')
            return int(s)
        v=json.loads(data.decode('ascii'),object_pairs_hook=unique,parse_int=nonnegative)
        require(type(v)is dict,'JSON object required')
        return v
    doc=decode(read(a.file))
    job=Session(doc,obj(a.log,270000) if a.log else None)
    if a.patch:job.apply(obj(a.patch,16384))
    if a.undo:job.undo()
    data=job.serialize() if a.save else None
    if a.out:output(job.current,a.out,a.raw)
    if a.save:
        with a.save.open('xb')as dest:dest.write(data)
    print(json.dumps(dict(**job.current.manifest(),revision=job.revision,allowed=operations(doc)),separators=(',',':')))
if __name__=='__main__':
    try:main()
    except Exception as exc:
        print('Rejected:',str(exc),file=sys.stderr)
        sys.exit(1)

