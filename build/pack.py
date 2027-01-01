#!/usr/bin/env python3
"""Packs the images for the web installer: gzip pieces of up to 64 MB and manifest.json.
usage: pack.py images-dir uboot-ram.img uboot-boot.img outdir version
images-dir is made by make-image.sh. Only pieces that hold data are packed; the installer erases the rest."""
import concurrent.futures, gzip, hashlib, json, mmap, os, sys, time, zlib
STEP = 64 << 20
START = {'vendor_b': 15787008, 'userdata': 17359872}; BOOT_B = 162600, 131072
MARKS = {'partition': b'LIBERNT-PART-ID!', 'disk': b'LIBERNT-DISK-ID!'}

def pack(job):
    out, name, path, at, size = job
    with open(path, 'rb') as f:
        f.seek(at); d = f.read(size)
    if not d.strip(b'\0'): return None
    z = gzip.compress(d, 9, mtime=0); file = f'{name}-{at // STEP:03d}.gz'
    with open(os.path.join(out, file), 'wb') as f: f.write(z)
    return {'at': at // 512, 'size': len(d), 'crc32': zlib.crc32(d), 'file': file, 'fileSize': len(z), 'sha256': hashlib.sha256(z).hexdigest()}

def jobs(out, name, path):
    size = os.path.getsize(path); fd = os.open(path, os.O_RDONLY); at = 0; found = set()
    while at < size:
        try: at = os.lseek(fd, at, os.SEEK_DATA)
        except OSError: break
        at -= at % STEP; found.add(at); at += STEP
    os.close(fd)
    return [(out, name, path, a, min(STEP, size - a)) for a in sorted(found)]

def main():
    src, ram, boot, out, version = sys.argv[1:]
    os.makedirs(out, exist_ok=True); partitions = []
    with concurrent.futures.ProcessPoolExecutor(min(8, os.cpu_count())) as pool:
        for name in 'vendor_b', 'userdata':
            path = os.path.join(src, name + '.img'); size = os.path.getsize(path)
            pieces = [p for p in pool.map(pack, jobs(out, name, path)) if p]
            part = {'name': name, 'first': START[name], 'sectors': size // 512, 'pieces': pieces}
            if name == 'vendor_b':
                with open(path, 'rb') as f, mmap.mmap(f.fileno(), 0, prot=mmap.PROT_READ) as m:
                    part['ids'] = {}
                    for k, v in MARKS.items():
                        found = []; at = m.find(v)
                        while at >= 0: found.append(at); at = m.find(v, at + 1)
                        if len(found) != 2: sys.exit(f'{k}: {len(found)} marks in the boot files, not 2')
                        part['ids'][k] = found
            partitions.append(part)
    b = open(boot, 'rb').read(); b += bytes(-len(b) % 4096); z = gzip.compress(b, 9, mtime=0)
    open(os.path.join(out, 'boot_b-000.gz'), 'wb').write(z)
    partitions.append({'name': 'boot_b', 'first': BOOT_B[0], 'sectors': BOOT_B[1], 'pieces': [{'at': 0, 'size': len(b), 'crc32': zlib.crc32(b),
                      'file': 'boot_b-000.gz', 'fileSize': len(z), 'sha256': hashlib.sha256(z).hexdigest()}]})
    d = open(ram, 'rb').read(); open(os.path.join(out, 'loader.img'), 'wb').write(d)
    commits = {n[7:]: open(os.path.join(src, n)).read().strip() for n in sorted(os.listdir(src)) if n.startswith('commit-')}
    m = {'format': 1, 'slots': ['a', 'b'], 'version': version, 'date': time.strftime('%Y-%m-%d'), 'commits': commits,
         'loader': {'file': 'loader.img', 'fileSize': len(d), 'sha256': hashlib.sha256(d).hexdigest()}, 'partitions': partitions}
    json.dump(m, open(os.path.join(out, 'manifest.json'), 'w'), indent=1)
    every = [p for q in partitions for p in q['pieces']]
    print(f'{len(every)} pieces, {sum(p["fileSize"] for p in every) / 1e6:.0f} MB to download, {sum(p["size"] for p in every) >> 20} MB to write')

if __name__ == '__main__': main()
