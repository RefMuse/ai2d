"""Explicit v0.3 raster adapter for Rust CLI builds without JPEG / WebP / EXIF codecs."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
if __package__:
    from .ai2d import Doc, read
else:
    from ai2d import Doc, read

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('document', type=Path)
    p.add_argument('--rust', type=Path, required=True, help='trusted ai2d executable')
    p.add_argument('--out', type=Path)
    args = p.parse_args()
    app = args.rust.resolve(strict=True)
    if not app.is_file() or (os.name == 'nt' and app.suffix.lower() != '.exe'):
        p.error('a native reader executable is required')
    document = Doc.unpack(read(args.document))
    payload = hashlib.sha256(document.source).digest() + document.original.convert('RGBA').tobytes()
    cmd = [str(app), 'unpack-host' if args.out else 'verify-host', str(args.document)]
    if args.out:
        cmd.append(str(args.out))
    subprocess.run(cmd, input=payload, check=True, shell=False,
                   creationflags=0x08000000 if os.name == 'nt' else 0)

if __name__ == '__main__':
    main()

