// Fastboot over WebUSB, as the phone's own bootloader and U-Boot speak it.
// SPDX-License-Identifier: GPL-2.0-or-later
export const FILTER = { vendorId: 0x18d1, classCode: 0xff, subclassCode: 0x42, protocolCode: 0x03 };
const CHUNK = 256 * 1024;
const text = new TextDecoder(), bytes = new TextEncoder();
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export class FastbootError extends Error {}   // the phone answered FAIL
export class ConnectionError extends Error {} // no answer, or the phone is gone

function within(promise, ms, what) {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new ConnectionError(`No answer from the phone (${what}).`)), ms); })])
    .finally(() => clearTimeout(timer));
}

export class Fastboot {
  constructor(device, log = () => {}) { this.device = device; this.log = log; }

  async open() {
    const d = this.device;
    try {
      if (!d.opened) await within(d.open(), 5000, 'open');
      if (!d.configuration) await d.selectConfiguration(1);
      const face = d.configuration.interfaces.find(i => i.alternates.some(a => a.interfaceClass === 0xff && a.interfaceSubclass === 0x42 && a.interfaceProtocol === 0x03));
      if (!face) throw new ConnectionError('This USB device is not in fastboot mode.');
      if (!face.claimed) await within(d.claimInterface(face.interfaceNumber), 5000, 'claim');
      const ends = face.alternates.find(a => a.interfaceClass === 0xff).endpoints;
      this.in = ends.find(e => e.direction === 'in').endpointNumber;
      this.out = ends.find(e => e.direction === 'out').endpointNumber;
    } catch (e) {
      if (e instanceof ConnectionError) throw e;
      const error = new ConnectionError(`The browser cannot open the phone: ${e.message}`);
      error.blocked = true; // another program or a missing driver or permission
      throw error;
    }
    return this;
  }

  async close() { try { await within(this.device.close(), 2000, 'close'); } catch { /* it is gone */ } }

  async answer(ms, what) {
    const r = await within(this.device.transferIn(this.in, 1024), ms, what).catch(e => { throw e instanceof ConnectionError ? e : new ConnectionError(e.message); });
    if (r.status !== 'ok') throw new ConnectionError(`USB error after "${what}": ${r.status}`);
    const t = text.decode(r.data);
    return [t.slice(0, 4), t.slice(4)];
  }

  async send(data, ms, what) {
    const r = await within(this.device.transferOut(this.out, data), ms, what).catch(e => { throw e instanceof ConnectionError ? e : new ConnectionError(e.message); });
    if (r.status !== 'ok') throw new ConnectionError(`USB error at "${what}": ${r.status}`);
  }

  // Sends a command; returns { value, info } of the final answer. With until: 'DATA' it stops at the data phase.
  async command(cmd, { ms = 10000, until = 'OKAY' } = {}) {
    if (cmd.length > 64) throw new Error(`Command too long: ${cmd}`);
    await this.send(bytes.encode(cmd), 5000, cmd);
    return this.finish(cmd, ms, until);
  }

  async finish(cmd, ms, until = 'OKAY') {
    const info = [];
    for (;;) {
      const [kind, value] = await this.answer(ms, cmd);
      if (kind === 'INFO' || kind === 'TEXT') info.push(value);
      else if (kind === 'FAIL') throw Object.assign(new FastbootError(value || 'refused'), { info });
      else if (kind === until) return { value, info };
      else throw new ConnectionError(`Unexpected answer to "${cmd}": ${kind}${value}`);
    }
  }

  // A command after which the phone restarts, perhaps before its answer arrives
  async leave(cmd) {
    try { await this.command(cmd, { ms: 15000 }); }
    catch (e) { if (!(e instanceof ConnectionError)) throw e; this.log(`After "${cmd}": ${e.message}`); }
  }

  async getvar(name) {
    try { return (await this.command(`getvar:${name}`)).value.trim(); }
    catch (e) { if (e instanceof FastbootError) return ''; throw e; }
  }

  // Puts data into the memory of the phone
  async download(data, progress = () => {}) {
    const size = data.byteLength.toString(16).padStart(8, '0');
    const { value } = await this.command(`download:${size}`, { until: 'DATA', ms: 120000 }); // it may still write the piece before
    if (parseInt(value, 16) !== data.byteLength) throw new ConnectionError('The phone expects another amount of data.');
    for (let at = 0; at < data.byteLength; at += CHUNK) {
      const part = data.subarray(at, Math.min(at + CHUNK, data.byteLength));
      await this.send(part, 20000, 'data');
      progress(at + part.byteLength);
    }
    await this.finish('data', 20000);
  }

  // Writes data at a place (in bytes) of a partition and leaves the rest of it alone. An image may have up to limit bytes.
  async flash(name, size, at, data, limit, progress = () => {}) {
    const most = Math.floor((limit - 4096) / BLOCK) * BLOCK;
    for (let from = 0; from < data.byteLength; from += most) {
      const part = data.subarray(from, from + most);
      await this.download(sparse(size, at + from, part), n => progress(from + Math.min(n, part.byteLength)));
      await this.command(`flash:${name}`, { ms: 120000 });
    }
    // The bootloader says OKAY first and writes afterwards. If that fails, only the next sparse image is told: send one without data.
    await this.download(sparse(size, size, new Uint8Array(0)));
    await this.command(`flash:${name}`, { ms: 120000 });
  }

  // SHA-1 of a part of a partition, as the bootloader reads it. Undefined if it cannot do that; it refuses userdata.
  async sha1(name, at, size) {
    try {
      const { info } = await this.command(`oem sha1sum ${name} ${at} ${size}`, { ms: 120000 });
      return info.map(l => l.trim().toLowerCase()).find(l => /^[0-9a-f]{40}$/.test(l));
    } catch (e) {
      if (e instanceof FastbootError && /not supported|invalid oem|unknown/i.test(e.message)) return undefined;
      throw e;
    }
  }
}

// An Android sparse image of a partition of size bytes: data at one place, and nothing said about the rest
const BLOCK = 4096;
export function sparse(size, at, data) {
  if (size % BLOCK || at % BLOCK || data.byteLength % BLOCK || at + data.byteLength > size) throw new Error('This piece does not fit into its partition.');
  const SKIP = 0xcac3, RAW = 0xcac1, after = size - at - data.byteLength;
  const chunks = [[SKIP, at], [RAW, data.byteLength], [SKIP, after]].filter(([, n]) => n);
  const image = new Uint8Array(28 + 12 * chunks.length + data.byteLength), v = new DataView(image.buffer);
  v.setUint32(0, 0xed26ff3a, true); v.setUint16(4, 1, true); v.setUint16(8, 28, true); v.setUint16(10, 12, true);
  v.setUint32(12, BLOCK, true); v.setUint32(16, size / BLOCK, true); v.setUint32(20, chunks.length, true);
  let to = 28;
  for (const [kind, n] of chunks) {
    const holds = kind === RAW ? n : 0;
    v.setUint16(to, kind, true); v.setUint32(to + 4, n / BLOCK, true); v.setUint32(to + 8, 12 + holds, true); to += 12;
    if (holds) { image.set(data, to); to += n; }
  }
  return image;
}

// The U-Boot that the installer runs from the phone's memory. The installer only reads with it: the bootloader can tell neither the IDs
// in the partition table nor what the partitions hold.
export class Loader extends Fastboot {
  async console() {
    try { return (await this.command('oem console', { ms: 15000 })).info; }
    catch (e) { if (e instanceof FastbootError) return e.info ?? []; throw e; } // empty
  }

  async run(cmd, ok, ms = 60000) {
    let failed = false;
    try { await this.command(`oem run:${cmd}`, { ms }); }
    catch (e) { if (!(e instanceof FastbootError)) throw e; failed = true; }
    const lines = await this.console(), out = lines.join('').replace(/[\r\n]/g, ''); // long lines come in several parts
    this.log(`> ${cmd}\n${lines.join('\n')}`.trim());
    if (failed || (ok && !ok.test(out))) throw new Error(`The phone could not do "${cmd}": ${out.slice(-200) || 'no output'}`);
    return out;
  }

  async prepare() {
    await this.console();
    await this.run('mmc dev 0');
    await this.run('setenv upaddr $fastboot_addr_r');
  }

  async read(sector, wanted) {
    const count = wanted + wanted % 2; // whole USB packets of 1024 bytes, so that the answer after them stays apart
    const size = count * 512, data = new Uint8Array(size);
    await this.run('mw.l $fastboot_addr_r deadbeef 100');
    await this.run(`mmc read $fastboot_addr_r ${sector.toString(16)} ${count.toString(16)}`, /blocks read: *OK/);
    await this.run(`setenv upsize ${size.toString(16)}`);
    const { value } = await this.command('upload', { until: 'DATA' });
    if (parseInt(value, 16) !== size) throw new ConnectionError('The phone sends another amount of data.');
    for (let at = 0; at < size;) {
      const r = await within(this.device.transferIn(this.in, Math.min(65536, Math.ceil((size - at) / 1024) * 1024)), 10000, 'read');
      if (r.status !== 'ok' || !r.data.byteLength || at + r.data.byteLength > size) throw new ConnectionError('Reading from the phone failed.');
      data.set(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength), at); at += r.data.byteLength;
    }
    await this.finish('upload', 10000);
    return data.subarray(0, wanted * 512);
  }

  async toBootloader() {
    await this.run('pmic dev pmic@0');
    await this.run('pmic write 0x88f 0x04');
    await this.leave('reboot');
  }
}
