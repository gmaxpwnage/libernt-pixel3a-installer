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
    const { value } = await this.command(`download:${size}`, { until: 'DATA' });
    if (parseInt(value, 16) !== data.byteLength) throw new ConnectionError('The phone expects another amount of data.');
    for (let at = 0; at < data.byteLength; at += CHUNK) {
      const part = data.subarray(at, Math.min(at + CHUNK, data.byteLength));
      await this.send(part, 20000, 'data');
      progress(at + part.byteLength);
    }
    await this.finish('data', 20000);
  }
}

// The U-Boot that the installer runs from the phone's memory: it takes commands and hands back their output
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

  // Sectors that the storage chip erases together
  async eraseGroup() {
    const found = /Erase Group Size: ([\d.]+) ([KM])iB/.exec(await this.run('mmc info'));
    const sectors = found ? found[1] * (found[2] === 'M' ? 2048 : 2) : 0;
    if (!Number.isInteger(sectors) || sectors < 1 || sectors & (sectors - 1) || sectors > 65536) throw new Error('The phone does not tell how its storage is erased.');
    return sectors;
  }

  // Fills sectors with zeros. A chip may extend an erase to whole groups, and so into the partition beside it: only the groups that
  // lie completely inside are erased, the rest is written.
  async clear(first, count, group) {
    const end = first + count, from = Math.ceil(first / group) * group, to = Math.floor(end / group) * group, most = Math.floor(0x200000 / group) * group;
    const zero = async (a, b) => { if (b > a) await this.write(a, new Uint8Array((b - a) * 512)); };
    if (from >= to) return zero(first, end);
    await zero(first, from);
    for (let at = from; at < to; at += most) {
      const n = Math.min(most, to - at);
      await this.run(`mmc erase ${at.toString(16)} ${n.toString(16)}`, /erased: *OK/, 120000);
    }
    await zero(to, end);
  }

  async write(sector, data, progress) {
    await this.download(data, progress);
    await this.run(`mmc write $fastboot_addr_r ${sector.toString(16)} ${(data.byteLength / 512).toString(16)}`, /written: *OK/);
  }

  // CRC-32 of sectors as the storage returns them
  async checksum(sector, count) {
    await this.run('mw.l $fastboot_addr_r deadbeef 100');
    await this.run(`mmc read $fastboot_addr_r ${sector.toString(16)} ${count.toString(16)}`, /blocks read: *OK/);
    const out = await this.run(`crc32 $fastboot_addr_r ${(count * 512).toString(16)}`, /==> [0-9a-f]{8}/);
    return parseInt(/==> ([0-9a-f]{8})/.exec(out)[1], 16);
  }

  async toBootloader() {
    await this.run('pmic dev pmic@0');
    await this.run('pmic write 0x88f 0x04');
    await this.leave('reboot');
  }
}
