"""Verify a v0.4 directory without reading, hashing, or synthesizing its payload."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import sys

MAGIC = b'AI2D\x04\r\n\x1a'
LIMIT = 176_000_000
PROFILES = ('', 'M5P3-5', 'M5P3-4', 'HA16', 'HRA6', 'HAPX', 'RGBA')
TAGS = ('', 'M5P3', 'M5P3', 'HA16', 'HRA6', 'HAPX', 'RGBA')
STEP = 48

def require(ok, why):
    if not ok:
        raise ValueError(why)

def sha(b):
    return hashlib.sha256(b).digest()

def unique(items):
    result = dict(items)
    require(len(result) == len(items), 'duplicate key')
    return result

def layout(prefix, length):
    require(96 <= len(prefix) and length <= LIMIT, 'truncated or oversized header')
    tag, size, end, w, h, kind, n, k = struct.unpack_from('<8sIIHHBBB', prefix)
    require(tag == MAGIC and size == length, 'version or file length')
    require(1 <= kind <= 6 and 1 <= w <= 4096 and 1 <= h <= 4096, 'profile or dimensions')
    require(k <= 60 and n == 1 + int(k > 0) and not any(prefix[23:32]), 'directory flags')
    require(end == 96 + n*STEP + 64*k and end < size, 'header size')
    if kind <= 2:
        require(w == h == 2048, 'material dimensions')
    elif kind < 6:
        require(min(w, h) >= 64, 'aperture dimensions')
    return end, w, h, kind, n, k

def directory(b, length):
    end, w, h, kind, n, k = layout(b, length)
    require(len(b) >= end and sha(b[:32]+b[64:end]) == b[32:64], 'directory digest')
    require(k or not any(b[64:96]), 'unexpected owner digest')
    sections, pos = [], end
    for i in range(n):
        tag, off, size, flags, digest = struct.unpack_from('<4sIII32s', b, 96 + STEP*i)
        name = 'A2Q1' if i else TAGS[kind]
        require(tag == name.encode() and not flags and off == pos and pos + size <= length, 'section extent')
        if i:
            require(11 <= size <= 2*w*h+65536, 'owner extent')
        elif kind <= 2:
            require(512 <= size <= 4_000_000, 'material extent')
        elif kind < 6:
            require(81 <= size <= 136_008_272, 'aperture extent')
        else:
            require(size == 4*w*h, 'raster extent')
        sections.append(dict(tag=name, offset=off, size=size, sha256=digest.hex()))
        pos += size
    require(pos == length, 'trailing bytes')
    roles = []
    for j in range(k):
        idx, m, flags, data = struct.unpack_from('<BBH60s', b, 96 + STEP*n + 64*j)
        require(idx == j+1 and not flags and 1 <= m <= 60 and not any(data[m:]), 'label framing')
        label = data[:m].decode('utf8')
        require(re.fullmatch(r'[A-Za-z0-9\u3400-\u4DBF\u4E00-\u9FFF][A-Za-z0-9\u3400-\u4DBF\u4E00-\u9FFF._ -]*',label), 'role syntax')
        require(label not in roles, 'duplicate label')
        roles.append(label)
    return dict(version='0.4', profile=PROFILES[kind], width=w, height=h, labels=roles,
                mask_sha256=b[64:96].hex() if k else None, blocks=sections, header=end, bytes=length,
                verified='directory only')

def peek(path):
    with Path(path).open('rb',buffering=0) as f:
        length = os.fstat(f.fileno()).st_size
        start = f.read(96)
        if start[:8] == MAGIC:
            end = layout(start, length)[0]
            return directory(start+f.read(end-96), length)
        require(length <= 60*1024**2, 'legacy size')
        f.seek(0)
        line = f.read(65537).split(b'\n',1)
        require(len(line) == 2, 'legacy framing')
        h = json.loads(line[0].decode('utf8'),object_pairs_hook=unique)
        require(h['format']=='ai2d-lab/0.3' and len(line[0])+1+h['sourceBytes']+h['maskBytes']==length,
                'legacy version or extent')
        return dict(version='0.3',size=h['size'],labels=[r['label'] for r in h['rows']],
                    bytes=length,header=len(line[0])+1,verified='unverified legacy hint')

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('documents',type=Path,nargs='+')
    args=ap.parse_args()
    for path in args.documents:
        print(json.dumps(peek(path),separators=(',',':')))
if __name__=='__main__':
    try:main()
    except Exception as exc:
        print('Rejected:',str(exc),file=sys.stderr)
        sys.exit(1)

