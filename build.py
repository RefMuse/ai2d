"""Build the local CPU libraries. No shell, network, or file discovery."""
from pathlib import Path
import argparse,os,subprocess,sys,shutil
HERE=Path(__file__).resolve().parent
def build(names, root=HERE):
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--avx2',action='store_true',help='enable AVX2 only on supporting machines')
    a=ap.parse_args()
    d=root/'build'
    d.mkdir(exist_ok=True)
    for name in names:
        src=root/'native'/(name+'.c')
        if os.name=='nt':
            cc=shutil.which('clang-cl') or shutil.which('cl')
            if not cc:raise SystemExit('Use an x64 Native Tools prompt with clang-cl or cl.')
            cmd=[cc,'/nologo','/O2','/MD','/DNDEBUG','/arch:AVX2' if a.avx2 else '/DNO_SIMD=1','/LD',str(src),'/Fe:'+name+'.dll','/link','/INCREMENTAL:NO']
        else:
            cmd=[os.getenv('CC','cc'),'-O3','-std=c11','-fPIC','-fwrapv','-mavx2' if a.avx2 else '-DNO_SIMD=1','-shared',str(src),'-lm','-o',name+'.so']
        subprocess.run(cmd,cwd=d,check=True,creationflags=0x08000000 if os.name=='nt' else 0)
if __name__=='__main__':build(['flora','ha','stream','owner'])

