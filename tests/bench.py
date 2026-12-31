"""Warm directory read including file open, stat, bounded read, checks and close."""
import argparse
import json
import statistics
import sys
import time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from catalog import peek

def benchmark(docs, runs=101):
    rows = [[] for _ in docs]
    meta = [peek(p) for p in docs]
    for i in range(runs):
        for j in range(len(docs)):
            k = (i+j)%len(docs)
            start=time.perf_counter_ns()
            actual=peek(docs[k])
            elapsed=time.perf_counter_ns()-start
            if actual!=meta[k]:
                raise ValueError('changed during run')
            rows[k].append(elapsed)
    for f,m,times in zip(docs,meta,rows):
        times.sort()
        print(json.dumps(dict(file=f.name,runs=runs,header_bytes=m['header'],version=m['version'],
              median_ms=statistics.median(times)/1e6,p95_ms=times[(95*runs+99)//100-1]/1e6,
              max_ms=times[-1]/1e6,verification=m['verified'])))

if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('files',nargs='*',type=Path)
    ap.add_argument('--runs',type=int,default=101)
    a=ap.parse_args()
    if not 7<=a.runs<=10001:
        ap.error('choose 7 to 10001 interleaved runs')
    benchmark(a.files or sorted((ROOT/'examples').glob('*.ai2d')),a.runs)

