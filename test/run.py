#!/usr/bin/env python3
"""Runs the page in Chromium against a pretended phone (phone.js). Needs playwright with its Chromium.
usage: [ONLY='case name'] run.py [release-dir]     with a directory made by build/pack.py it also installs that release completely.
DUMPS=file.json: reads of a real phone, [[first sector, base64], ...], to run the checks against (private, never publish)"""
import asyncio, base64, functools, gzip, hashlib, http.server, json, os, random, struct, sys, tempfile, threading, uuid, zlib
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); SITE = os.path.join(HERE, '..', 'site')
b64 = lambda d: base64.b64encode(d).decode()
USERDATA = uuid.UUID('11111111-2222-3333-4444-555555555555'); DISK = uuid.UUID('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
PARTS = {'xbl_a': (296, 7168), 'xbl_b': (7464, 7168), 'xbl_config_a': (14632, 256), 'xbl_config_b': (14888, 256), 'tz_a': (15144, 4096), 'tz_b': (19240, 4096),
  'aop_a': (23336, 1024), 'aop_b': (24360, 1024), 'hyp_a': (25384, 1024), 'hyp_b': (26408, 1024), 'boot_a': (31528, 131072), 'boot_b': (162600, 131072),
  'keymaster_a': (293672, 1024), 'keymaster_b': (294696, 1024), 'cmnlib_a': (295720, 1024), 'cmnlib64_a': (296744, 1024), 'cmnlib_b': (297768, 1024),
  'cmnlib64_b': (298792, 1024), 'modem_a': (299816, 225280), 'modem_b': (525096, 225280), 'abl_a': (877352, 4096), 'abl_b': (881448, 4096),
  'dtbo_a': (996752, 16440), 'dtbo_b': (1013192, 16440), 'persist': (1037824, 81920), 'devcfg_a': (1122816, 256), 'devcfg_b': (1123072, 256),
  'qupfw_a': (1123328, 128), 'qupfw_b': (1123456, 128), 'vbmeta_a': (1401600, 128), 'vbmeta_b': (1401728, 128), 'system_a': (1451008, 6381568),
  'system_b': (7832576, 6381568), 'vendor_a': (14214144, 1572864), 'vendor_b': (15787008, 1572864), 'userdata': (17359872, 103000000)}

def reads(parts=PARTS, empty=(), android=True, slot='a', stock=False): # stock: vendor lies in the partition vendor_x, as Google's Android 12 has it
    g = bytearray(34 * 512); g[512:604] = struct.pack('<8sIIIIQQQQ16sQIII', b'EFI PART', 0x10000, 92, 0, 0, 1, 99, 34, 98, DISK.bytes_le, 2, len(parts), 128, 0)
    for i, (n, (f, c)) in enumerate(parts.items()):
        ident = USERDATA if n == 'userdata' else uuid.uuid5(DISK, n)
        g[1024 + 128 * i:1152 + 128 * i] = struct.pack('<16s16sQQQ72s', DISK.bytes, ident.bytes_le, f, f + c - 1, 0, n.encode('utf-16le'))
    out = [(0, bytes(g))]
    for n, (f, c) in parts.items():
        if n[-2:] in ('_a', '_b') and n[:-2] not in ('system', 'vendor', 'modem') and n not in empty: out.append((f, b'\x7fELF' + bytes(508)))
    if android:
        s = PARTS['system_' + slot][0]; geo = bytearray(512); struct.pack_into('<II', geo, 0, 0x616c4467, 52); struct.pack_into('<III', geo, 40, 65536, 2, 4096)
        names = [b'system_' + slot.encode(), b'vendor_' + slot.encode()]; ext = [(2226648, 0, 2048, 0), (991624, 0, 37464, 1) if stock else (1163856, 0, 2228696, 0)]
        t = b''.join(struct.pack('<36sIIII', n, 1, i, 1, 0) for i, n in enumerate(names)); e = b''.join(struct.pack('<QIQI', *x) for x in ext)
        d = b''.join(struct.pack('<QIIQ36sI', 2048, 0, 0, 0, n, 0) for n in names)
        h = struct.pack('<IHHI32sI32s', 0x414c5030, 10, 0, 128, b'', len(t + e + d), b'') + struct.pack('<12I', 0, 2, 52, len(t), 2, 24, len(t + e), 0, 48, len(t + e), 2, 64)
        ext4 = bytes(56) + b'\x53\xef' + bytes(454)
        out += [(s + 8, bytes(geo)), (s + 24, (h + t + e + d).ljust(4096, b'\0')), ((PARTS['vendor_' + slot][0] + 37464 if stock else s + 2228696) + 2, ext4), (PARTS['persist'][0] + 2, ext4), (PARTS['modem_' + slot][0], bytes(510) + b'\x55\xaa')]
        out.append((PARTS['boot_' + slot][0], b'ANDROID!'.ljust(64, b'\0') + b'console=ttyMSM0'.ljust(960, b'\0')))
    return [[f, b64(d)] for f, d in out]

def small(out): # a release like pack.py makes it, only with little in it
    rnd = random.Random(1); M = 1 << 20; parts = []
    def piece(name, at, d):
        z = gzip.compress(d, 1); f = f'{name}-{at}.gz'; open(os.path.join(out, f), 'wb').write(z)
        return {'at': at, 'size': len(d), 'crc32': zlib.crc32(d), 'file': f, 'fileSize': len(z), 'sha256': hashlib.sha256(z).hexdigest()}
    v = bytearray(rnd.randbytes(4 * M)); ids = {'partition': [5000, 9000], 'disk': [5024, 9024]}
    for k, m in ('partition', b'LIBERNT-PART-ID!'), ('disk', b'LIBERNT-DISK-ID!'):
        for a in ids[k]: v[a:a + 16] = m
    parts.append({'name': 'vendor_b', 'first': 15787008, 'sectors': 1572864, 'pieces': [piece('vendor_b', 0, bytes(v))], 'ids': ids})
    parts.append({'name': 'userdata', 'first': 17359872, 'sectors': 776 * 131072, 'pieces': [piece('userdata', a * 131072, rnd.randbytes(2 * M)) for a in (0, 388, 775)]})
    parts.append({'name': 'boot_b', 'first': 162600, 'sectors': 131072, 'pieces': [piece('boot_b', 0, b'ANDROID!' + bytes(4088) + rnd.randbytes(M - 4096))]})
    l = b'ANDROID!' + rnd.randbytes(M - 8); open(os.path.join(out, 'loader.img'), 'wb').write(l)
    json.dump({'format': 1, 'slots': ['a', 'b'], 'version': 'test', 'commits': {}, 'loader': {'file': 'loader.img', 'fileSize': len(l), 'sha256': hashlib.sha256(l).hexdigest()}, 'partitions': parts}, open(os.path.join(out, 'manifest.json'), 'w'))

def serve(images):
    class H(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, p): p = p.split('?')[0]; return os.path.join(images, p[8:]) if p.startswith('/images/') else os.path.join(SITE, p.lstrip('/') or 'index.html')
        def log_message(self, *a): pass
    s = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=s.serve_forever, daemon=True).start(); return f'http://127.0.0.1:{s.server_port}/'

pages = {}
async def page_for(browser, url, case):
    p = await (await browser.new_context(viewport={'width': 900, 'height': 900})).new_page(); p.errors = []
    p.on('pageerror', lambda e: p.errors.append(str(e)))
    await p.add_init_script('window.PHONE = ' + json.dumps(case) + ';\n' + open(os.path.join(HERE, 'phone.js')).read())
    pages[asyncio.current_task().get_name()] = p; await p.goto(url); return p
state = lambda p: p.evaluate('({...STATE})')
async def until(p, text, ms=30000): await p.locator('#card', has_text=text).wait_for(timeout=ms)
async def connect(p): await p.check('#agree'); await p.click('#main')
async def install(p): await connect(p); await until(p, 'Ready to install'); await p.click('#main')

async def installed(p, images, ms, slot='b'):
    await until(p, 'LiberNT is installed', ms); s = await state(p); m = json.load(open(os.path.join(images, 'manifest.json')))
    assert s['started'] == slot and s['booted'] == 1 and not s['problems'] and not p.errors, (s['problems'], p.errors, s['mode'])
    for part in m['partitions']: part['name'] = part['name'].replace('_b', '_' + slot); part['first'] = PARTS[part['name']][0]
    for part in m['partitions']: # what the phone holds equals the release with this phone's IDs
        for q in part['pieces']:
            d = bytearray(gzip.open(os.path.join(images, q['file'])).read())
            for k, v in ('partition', USERDATA), ('disk', DISK):
                for a in part.get('ids', {}).get(k, []): d[a:a + 16] = v.bytes_le
            assert await p.evaluate(f"CRC(READ({part['first'] + q['at']}, {q['size'] // 512}))") == zlib.crc32(d), q['file']
    assert s['erased'] == ['userdata'] and not any(c.startswith('oem run:mmc') and not c.startswith('oem run:mmc read') and c != 'oem run:mmc dev 0' for c in s['log']), s['log']
    allowed = [(q['first'], q['first'] + q['sectors']) for q in m['partitions']]
    for a, n in s['writes']: assert any(x <= a and a + n <= y for x, y in allowed), ('outside', a, n)
    return s

async def main():
    release = sys.argv[1] if len(sys.argv) > 1 else None; tmp = tempfile.mkdtemp(); small(tmp); url = serve(tmp); good = {'reads': reads()}
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(); results = []
        def untouched(s): assert not s['writes'] and not s['erased'], s
        async def normal():
            p = await page_for(browser, url, good); await install(p); s = await installed(p, tmp, 60000); assert s['asked'] == 1 and s['sums'] == ['vendor_b', 'boot_b']
        async def asks_again():
            p = await page_for(browser, url, {**good, 'serialChanges': True}); await install(p); await p.locator('#main', has_text='Connect again').wait_for(timeout=40000); await p.click('#main')
            s = await installed(p, tmp, 60000); assert s['asked'] == 2
        async def small_limit(): # the bootloader takes less than a piece at once.
            p = await page_for(browser, url, {**good, 'limit': '0x100000'}); await install(p); s = await installed(p, tmp, 60000); assert max(n for a, n in s['writes']) <= 2040
        async def googles_android():
            p = await page_for(browser, url, {'reads': reads(stock=True)}); await install(p); await installed(p, tmp, 60000)
        async def other_slot(start): # LiberNT goes into slot A then, whichever is active
            p = await page_for(browser, url, {'reads': reads(stock=True, slot='b'), 'slot': start}); await install(p); s = await installed(p, tmp, 60000, 'a'); assert s['sums'] == ['vendor_a', 'boot_a']
        async def old_release(): # its U-Boot cannot start from slot A
            other = tempfile.mkdtemp(); small(other); f = os.path.join(other, 'manifest.json'); m = json.load(open(f)); del m['slots']; json.dump(m, open(f, 'w')); u = serve(other)
            p = await page_for(browser, u, {'reads': reads(slot='b'), 'slot': 'b'}); await install(p); await until(p, 'only works with Android in slot A'); untouched(await state(p))
            p = await page_for(browser, u, good); await install(p); await installed(p, other, 60000)
        async def old_bootloader(): # has neither the lock on vendor_b nor the commands around it
            p = await page_for(browser, url, {**good, 'old': True}); await install(p); s = await installed(p, tmp, 60000); assert not s['sums']
        async def write_fails(n, name): # the bootloader says OKAY and tells of the failure later
            p = await page_for(browser, url, {**good, 'failAt': n}); await install(p); await until(p, f'could not write {name}', 60000); await until(p, 'not broken'); s = await state(p); assert s['slot'] == 'a' and len(s['writes']) == n
        async def refused(case, text):
            p = await page_for(browser, url, {**good, **case}); await install(p); await until(p, text); untouched(await state(p)); assert not p.errors, p.errors
        async def wrong_phone():
            p = await page_for(browser, url, {**good, 'product': 'bonito'}); await connect(p); await until(p, 'Pixel 3a XL'); untouched(await state(p))
        async def unlock():
            p = await page_for(browser, url, {**good, 'unlocked': 'no'}); await connect(p); await until(p, 'Unlock the bootloader'); await p.click('#main'); await until(p, 'Confirm on the phone')
            await p.wait_for_timeout(600); await p.click('#main'); await until(p, 'Ready to install'); assert (await state(p))['unlocked'] == 'yes'
        async def no_unlock():
            p = await page_for(browser, url, {**good, 'unlocked': 'no', 'refuse': True}); await connect(p); await until(p, 'Unlock the bootloader'); await p.click('#main'); await until(p, 'OEM unlocking')
        async def bad_read(): # the storage returns something else: no switch to slot B
            p = await page_for(browser, url, {**good, 'flip': 'boot_b'}); await install(p); await until(p, 'returns other data', 60000); s = await state(p); assert s['slot'] == 'a' and s['mode'] == 'stock'
        async def unplugged():
            p = await page_for(browser, url, {**good, 'unplugAt': 3}); await install(p); await until(p, 'The installation stopped', 60000); await until(p, 'not broken'); s = await state(p); assert s['slot'] == 'a'
        async def blocked():
            p = await page_for(browser, url, {**good, 'blocked': True}); await connect(p); await until(p, 'cannot open the phone')
        async def no_usb():
            p = await page_for(browser, url, {'noUsb': True}); await until(p, 'Chrome'); assert not p.errors
        async def cancelled():
            p = await page_for(browser, url, {'absent': True}); await connect(p); await p.wait_for_timeout(300); assert await p.is_enabled('#main') and not await p.is_visible('#problem')
        async def android(slot, active):
            p = await page_for(browser, url, {'reads': reads(slot=slot), 'slot': active}); await p.click('#back summary'); await p.click('#android'); await until(p, 'erases LiberNT'); await p.click('#main'); await until(p, 'Android starts')
            s = await state(p); assert s['started'] == slot and s['erased'] == ['userdata', 'metadata'] and not s['writes'] and not s['problems'], s
        async def no_android(): # nothing is erased then
            p = await page_for(browser, url, {'reads': reads(android=False), 'slot': 'b'}); await p.click('#back summary'); await p.click('#android'); await until(p, 'erases LiberNT'); await p.click('#main'); await until(p, 'no complete Android'); untouched(await state(p))
        async def damaged_download():
            other = tempfile.mkdtemp(); small(other); f = [x for x in os.listdir(other) if x.startswith('userdata')][0]; open(os.path.join(other, f), 'ab').write(b'x')
            p = await page_for(browser, serve(other), good); await install(p); await until(p, 'Downloading', 5000); await until(p, 'arrived damaged', 40000); untouched(await state(p))
        async def real():
            p = await page_for(browser, serve(release), good); await install(p); await p.locator('#status', has_text='Writing').wait_for(timeout=120000); await p.screenshot(path=os.path.join(tmp, 'writing.png')); await installed(p, release, 400000)
        moved = {**PARTS, 'vendor_b': (15787009, 1572863)}; smaller = {**PARTS, 'userdata': (17359872, 101711871)}
        cases = {'normal': normal(), 'asks again': asks_again(), 'small images': small_limit(), 'old bootloader': old_bootloader(), "Google's Android": googles_android(), 'Android in slot B': other_slot('b'), 'Android in slot B, slot A active': other_slot('a'), 'old release': old_release(),
          'writing vendor_b fails': write_fails(1, 'vendor_b'), 'writing the last piece of userdata fails': write_fails(4, 'userdata'), 'writing boot_b fails': write_fails(5, 'boot_b'), 'wrong phone': wrong_phone(), 'unlock': unlock(), 'unlock refused': no_unlock(),
          'moved partition': refused({'reads': reads(moved)}, 'vendor_b of this phone is not as'), 'storage too small': refused({'reads': reads(smaller)}, 'userdata of this phone is not as'),
          'no Android': refused({'reads': reads(android=False)}, 'no complete Android'), 'empty slot B': refused({'reads': reads(empty=('abl_b',))}, 'abl_b is empty'),
          'boot files not accepted': refused({'never': True}, 'does not accept the boot files'), 'wrong data on the phone': bad_read(), 'unplugged': unplugged(), 'phone blocked': blocked(),
          'browser without USB': no_usb(), 'no phone chosen': cancelled(), 'back to Android': android('a', 'b'), 'back to Android in slot B': android('b', 'a'), 'back, with Android active already': android('b', 'b'), 'back without an Android': no_android(), 'damaged download': damaged_download()}
        if release: cases['the real release'] = real()
        async def dumps(): # every check passes on the real data, and then the bootloader refuses
            p = await page_for(browser, url, {'reads': json.load(open(os.environ['DUMPS'])), 'never': True}); await install(p); await until(p, 'does not accept the boot files', 60000); untouched(await state(p))
        if os.environ.get('DUMPS'): cases['a real phone'] = dumps()
        async def one(name, c):
            pages[name] = None; asyncio.current_task().set_name(name)
            try: await c; results.append(True); print('ok   ', name, flush=True)
            except Exception as e:
                results.append(False); print('FAIL ', name, repr(e)[:600], flush=True)
                if pages[name]: print(await pages[name].evaluate("$1 => document.getElementById('card').innerText + '\\n' + document.getElementById('log').textContent.slice(-1500)"), pages[name].errors, flush=True)
        if os.environ.get('ONLY'): [c.close() for n, c in cases.items() if n != os.environ['ONLY']]; cases = {os.environ['ONLY']: cases[os.environ['ONLY']]}
        await asyncio.gather(*(one(n, c) for n, c in cases.items())); await browser.close()
        print(f'{sum(results)} of {len(results)} passed; pictures in {tmp}'); return 0 if all(results) else 1
if __name__ == '__main__': sys.exit(asyncio.run(main()))
