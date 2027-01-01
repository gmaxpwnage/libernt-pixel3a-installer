// A pretended Pixel 3a for navigator.usb: the stock bootloader (flash, erase and sha1sum as in the code of b4s4-0.4-8048689) and the
// U-Boot loader, which only reads here. Keeps written sectors in memory, by pieces.
// window.PHONE sets the case: { product, unlocked, slot, reads, serialChanges, limit, old, never, flip, failAt, unplugAt }
(() => {
  const P = window.PHONE, enc = new TextEncoder(), dec = new TextDecoder(), SECTOR = 512;
  const T = new Uint32Array(256).map((_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; return c; });
  const crc = d => { let c = ~0; for (let i = 0; i < d.length; i++) c = (c >>> 8) ^ T[(c ^ d[i]) & 255]; return ~c >>> 0; };
  const S = window.STATE = { mode: 'stock', slot: P.slot ?? 'a', log: [], writes: [], booted: 0, erased: [], sums: [], unlocked: P.unlocked ?? 'yes', problems: [] };
  const disk = new Map(); // sector / 2048 → 1 MB
  const MB = 2048;
  const fixed = (P.reads ?? []).map(([at, b64]) => [at, Uint8Array.from(atob(b64), c => c.charCodeAt(0))]);
  const chunk = (n, make) => { let c = disk.get(n); if (!c && make) { c = new Uint8Array(MB * SECTOR); base(n * MB, c); disk.set(n, c); } return c; };
  function base(first, out) { for (const [at, d] of fixed) for (let i = 0; i < d.length; i += SECTOR) { const s = at + i / SECTOR - first; if (s >= 0 && s < out.length / SECTOR) out.set(d.subarray(i, i + SECTOR), s * SECTOR); } }
  const read = (first, n) => { const o = new Uint8Array(n * SECTOR); for (let s = first; s < first + n;) { const c = Math.floor(s / MB), i = s - c * MB, k = Math.min(MB - i, first + n - s); let m = chunk(c); if (!m && fixed.some(([at, d]) => at < (c + 1) * MB && at + d.length / SECTOR > c * MB)) m = chunk(c, true); if (m) o.set(m.subarray(i * SECTOR, (i + k) * SECTOR), (s - first) * SECTOR); s += k; } return o; };
  const write = (first, d) => { const n = d.length / SECTOR; for (let s = first; s < first + n;) { const c = Math.floor(s / MB), i = s - c * MB, k = Math.min(MB - i, first + n - s); chunk(c, true).set(d.subarray((s - first) * SECTOR, (s - first + k) * SECTOR), i * SECTOR); s += k; } };
  const erase = (first, n) => { for (let s = first; s < first + n;) { const c = Math.floor(s / MB), i = s - c * MB, k = Math.min(MB - i, first + n - s); if (k === MB) disk.set(c, undefined), disk.delete(c), blank.add(c); else chunk(c, true).fill(0, i * SECTOR, (i + k) * SECTOR); s += k; } };
  const blank = new Set();
  window.READ = read; window.CRC = crc;
  let memory = new Uint8Array(0), env = {}, recorded = [], device, granted = false, expect = 0, got = null, at = 0, queue = [], waiting = null;
  const reply = (...a) => { for (const x of a) queue.push(typeof x === 'string' ? enc.encode(x) : x); if (waiting && queue.length) { const w = waiting; waiting = null; w(); } };
  const say = t => { for (const l of t.split('\n')) for (let i = 0; i === 0 || i < l.length; i += 59) recorded.push(l.slice(i, i + 59)); };
  function shell(c) {
    c = c.replaceAll('$fastboot_addr_r', '1a000000'); const w = c.split(' ');
    if (c === 'mmc dev 0') return say('switch to partitions #0, OK\nmmc0(part 0) is current device');
    if (w[0] === 'setenv') { env[w[1]] = w[2]; return; }
    if (w[0] === 'mw.l') { memory = memory.slice(); new DataView(memory.buffer).byteLength >= 4 && memory.set([0xef, 0xbe, 0xad, 0xde]); return; }
    if (w[0] === 'mmc' && w[1] === 'read') { const [a, n] = [parseInt(w[3], 16), parseInt(w[4], 16)]; memory = read(a, n); return say(`\nMMC read: dev # 0, block # ${a}, count ${n} ... ${n} blocks read: OK`); }
    if (c === 'pmic dev pmic@0') return say('dev: 0 @ pmic@0');
    if (c === 'pmic write 0x88f 0x04') { S.toBootloader = true; return; }
    S.problems.push('unknown: ' + c); return false;
  }
  // --- Flashing with the stock bootloader
  const parts = new Map(); // from the partition table
  { const d = read(0, 34), v = new DataView(d.buffer); for (let i = 0; i < 128 && 1152 + 128 * i <= d.length; i++) { const a = 1024 + 128 * i, first = Number(v.getBigUint64(a + 32, true)); if (first) parts.set(new TextDecoder('utf-16le').decode(d.subarray(a + 56, a + 128)).replace(/\0.*$/, ''), [first, Number(v.getBigUint64(a + 40, true)) - first + 1]); } }
  let allowed = false, failed = null, flashes = 0;
  const logical = n => /^(system|vendor|product)_[ab]$/.test(n) && !allowed && !P.old;
  function put(first, d) { S.writes.push([first, d.length / SECTOR]); if (++flashes === P.failAt) return false; write(first, d); return true; }
  // What the bootloader does to a raw image for boot_x that has no command line or no OS version: it takes them from the boot partition
  // of the active slot, and writes that. Sparse images stay as they are.
  function complete(d) {
    const v = new DataView(d.buffer, d.byteOffset, d.length), old = read(parts.get(`boot_${S.slot}`)[0], 8), android = x => dec.decode(x.subarray(0, 8)) === 'ANDROID!';
    if (!android(d) || v.getUint32(0x28, true) > 2 || (d[0x40] && v.getUint32(0x2c, true)) || !android(old)) return;
    if (!d[0x40]) d.set(old.subarray(0x40, 0x240), 0x40);
    if (!v.getUint32(0x2c, true)) d.set(old.subarray(0x2c, 0x30), 0x2c);
  }
  function flash(n) {
    if (!memory.length) return 'FAILno data available to flash';
    if (logical(n)) return 'FAILPartition should be flashed in fastbootd';
    const d = memory, v = new DataView(d.buffer, d.byteOffset, d.length), [first, sectors] = parts.get(n) ?? []; memory = new Uint8Array(0);
    if (!first) return `FAIL(${n}) No such partition`;
    if (v.byteLength >= 0x660 && /^boot_/.test(n)) complete(d);
    if (d.length < 29 || v.getUint32(0, true) !== 0xed26ff3a) return d.length > sectors * SECTOR || !put(first, d.length % SECTOR ? S.problems.push('odd image') && d : d) ? 'FAILFailed to write to partition' : 'OKAY';
    if (failed) { failed = null; return 'FAILChunk write failed'; } // of the image before this one
    if (v.getUint16(4, true) !== 1 || v.getUint16(8, true) !== 28 || v.getUint16(10, true) !== 12) return 'FAILSparse version not supported';
    const block = v.getUint32(12, true), total = v.getUint32(16, true); let a = 28, b = 0; const todo = [];
    if (block * total > sectors * SECTOR) return 'FAILImage size bigger than partition';
    for (let i = 0; i < v.getUint32(20, true); i++) {
      const kind = v.getUint16(a, true), count = v.getUint32(a + 4, true), size = v.getUint32(a + 8, true);
      if (kind === 0xcac1) { if (size !== 12 + count * block || a + size > d.length) return `FAILChunk(${i}) total size mismatch`; todo.push([first + b * block / SECTOR, d.subarray(a + 12, a + size)]); }
      else if (kind !== 0xcac3 || size !== 12) return `FAILChunk(${i}) unknown type`;
      a += size; b += count;
    }
    if (b !== total || a !== d.length) S.problems.push('sparse image does not add up');
    for (const [s, x] of todo) if (!put(s, x)) failed = true; // OKAY comes all the same, as from the phone
    return 'OKAY';
  }
  async function sha1sum(n, from, size) {
    if (!/^(vendor|boot|abl|dtbo)_[ab]$/.test(n)) return reply(`FAILNot allowed to sha1sum the partition ${n}`.slice(0, 64));
    if (from % 4096 || size % 4096 || !size) return reply('FAILOffset and size must be 4KB aligned');
    const d = read(parts.get(n)[0] + from / SECTOR, size / SECTOR); if (P.flip === n) d[5] ^= 1;
    const h = [...new Uint8Array(await crypto.subtle.digest('SHA-1', d))].map(x => x.toString(16).padStart(2, '0')).join('');
    S.sums.push(n); reply(`INFOHash: partition=${n} size=0x${size.toString(16)}`, 'INFOsha1sum:', 'INFO' + h.toUpperCase(), 'OKAY');
  }
  function restart(mode, ms = 300) {
    allowed = false; failed = null;
    const old = device; old.gone = true; if (waiting) { waiting = null; old.fail?.(new DOMException('The device was disconnected.', 'NetworkError')); }
    device = null; S.mode = mode;
    setTimeout(() => { queue = []; device = mode === 'off' ? null : make(); if (P.serialChanges && mode === 'loader') granted = false; }, ms);
  }
  function command(c) {
    S.log.push(c); if (c.length > 64) S.problems.push('too long: ' + c);
    const stock = S.mode === 'stock';
    if (c.startsWith('getvar:')) {
      const v = { product: P.product ?? 'sargo', unlocked: S.unlocked, 'current-slot': S.slot, 'version-bootloader': stock ? 'b4s4-0.4-8048689' : 'U-Boot 2027.01-rc5', 'battery-voltage': '4100', 'battery-soc-ok': 'yes', 'max-download-size': P.limit ?? '0x10000000' }[c.slice(7)];
      return reply(v === undefined ? 'FAILGetVar Variable Not found' : 'OKAY' + v);
    }
    if (c.startsWith('download:')) { expect = parseInt(c.slice(9), 16); got = new Uint8Array(expect); at = 0; return reply('DATA' + c.slice(9)); }
    if (stock) {
      if (c === 'boot') { if (dec.decode(memory.subarray(0, 8)) !== 'ANDROID!') return reply('FAILno image'); reply('OKAY'); S.booted++; return setTimeout(() => restart('loader'), 50); }
      if (c === 'flashing unlock') { if (P.refuse) return reply('FAILflashing unlock is not allowed'); reply('OKAY'); S.unlocked = 'yes'; return setTimeout(() => restart('stock'), 50); }
      if (/^set_active:[ab]$/.test(c)) { S.slot = c.slice(-1); return reply('OKAY'); }
      if (c.startsWith('erase:')) { const n = c.slice(6); if (logical(n)) return reply('FAILPartition should be erased in fastbootd'); S.erased.push(n); if (parts.has(n)) erase(...parts.get(n)); return reply('OKAY'); }
      if (c.startsWith('flash:')) return reply(flash(c.slice(6)));
      if (c === 'oem allow-flash-super') { if (P.old || P.never) return reply('FAILInvalid oem command allow-flash-super'); allowed = true; return reply('OKAY'); }
      if (c.startsWith('oem sha1sum ')) { const w = c.split(' '); return P.old ? reply('FAILInvalid oem command sha1sum') : void sha1sum(w[2], +w[3], +w[4]); }
      if (c === 'reboot') { S.started = S.slot; return setTimeout(() => restart('off'), 20); } // without an answer
    } else {
      if (c === 'oem console') { if (!recorded.length) return reply('FAILEmpty console'); const r = recorded; recorded = []; return reply(...r.map(l => 'INFO' + l), 'OKAY'); }
      if (c.startsWith('oem run:')) return reply(shell(c.slice(8)) === false ? 'FAIL' : 'OKAY');
      if (c === 'upload') { const n = parseInt(env.upsize, 16), d = memory.slice(0, n); reply('DATA' + n.toString(16).padStart(8, '0')); for (let i = 0; i < n; i += 4096) reply(d.subarray(i, i + 4096)); return reply('OKAY'); }
      if (c === 'reboot') { reply('OKAY'); return setTimeout(() => restart(S.toBootloader ? 'stock' : 'off'), 20); }
    }
    S.problems.push(`${S.mode}: unknown ${c}`); reply('FAILunknown command');
  }
  const make = () => {
    const ends = [{ endpointNumber: 1, direction: 'in' }, { endpointNumber: 1, direction: 'out' }], alt = { interfaceClass: 255, interfaceSubclass: 66, interfaceProtocol: 3, endpoints: ends };
    const d = {
      vendorId: 0x18d1, productId: 0x4ee0, opened: false, configuration: null,
      async open() { if (d.gone) throw new DOMException('gone', 'NotFoundError'); if (P.blocked) throw new DOMException('Access denied.', 'SecurityError'); d.opened = true; }, async close() { d.opened = false; },
      async selectConfiguration() { d.configuration = { interfaces: [{ interfaceNumber: 0, claimed: false, alternates: [alt] }] }; },
      async claimInterface() { d.configuration.interfaces[0].claimed = true; },
      async transferOut(_, b) {
        if (d.gone || !d.opened) throw new DOMException('The device was disconnected.', 'NetworkError');
        const u = new Uint8Array(b.buffer ?? b, b.byteOffset ?? 0, b.byteLength);
        if (got) { got.set(u, at); at += u.length; if (at === expect) { memory = got; got = null; reply('OKAY'); } if (P.unplugAt && S.writes.length >= P.unplugAt) restart('off'); } else command(dec.decode(u));
        return { status: 'ok', bytesWritten: u.length };
      },
      async transferIn(_, n) {
        if (d.gone) throw new DOMException('The device was disconnected.', 'NetworkError');
        if (!queue.length) await new Promise((ok, no) => { waiting = ok; d.fail = no; });
        // bulk transfers go on until the buffer is full or a short packet arrives
        const out = []; let size = 0;
        do { const q = queue.shift(); out.push(q); size += q.length; if (q.length % 512) break; } while (size < n && queue.length);
        if (size > n) S.problems.push('babble'); const r = new Uint8Array(size); let i = 0; for (const q of out) { r.set(q, i); i += q.length; }
        return { status: 'ok', data: new DataView(r.buffer) };
      },
    };
    return d;
  };
  device = P.absent ? null : make();
  Object.defineProperty(navigator, 'usb', { value: P.noUsb ? undefined : {
    addEventListener() {}, async getDevices() { return granted && device ? [device] : []; },
    async requestDevice() { S.asked = (S.asked ?? 0) + 1; if (!navigator.userActivation.isActive) throw new DOMException('no gesture', 'SecurityError'); if (!device) throw new DOMException('No device selected.', 'NotFoundError'); granted = true; return device; },
  } });
})();
