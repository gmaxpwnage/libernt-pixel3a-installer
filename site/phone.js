// What has to be true for a Pixel 3a before anything on it is erased. All of this only reads.
// SPDX-License-Identifier: GPL-2.0-or-later
export class PhoneError extends Error {}
const EXT4 = 0xef53, view = d => new DataView(d.buffer, d.byteOffset, d.byteLength);

// Partition table: { disk: 16 bytes, parts: Map(name → { first, sectors, id }) }
export function parseTable(d) {
  const v = view(d), head = 512;
  if (new TextDecoder().decode(d.subarray(head, head + 8)) !== 'EFI PART' || v.getUint32(head + 84, true) !== 128 || v.getBigUint64(head + 72, true) !== 2n)
    throw new PhoneError('The partition table of this phone has an unknown format.');
  const parts = new Map(), count = Math.min(v.getUint32(head + 80, true), (d.byteLength - 1024) / 128);
  for (let i = 0; i < count; i++) {
    const at = 1024 + 128 * i, first = Number(v.getBigUint64(at + 32, true)), last = Number(v.getBigUint64(at + 40, true));
    if (!first || last < first) continue;
    const name = new TextDecoder('utf-16le').decode(d.subarray(at + 56, at + 128)).replace(/\0.*$/, '');
    if (parts.has(name)) throw new PhoneError(`The partition table names ${name} twice.`);
    parts.set(name, { first, sectors: last - first + 1, id: d.slice(at + 16, at + 32) });
  }
  return { disk: d.slice(head + 56, head + 72), parts };
}

// The partitions of a release with the names for a slot. The files are the same for both.
export const inSlot = (manifest, slot) => manifest.partitions.map(p => ({ ...p, name: p.name.replace(/_b$/, `_${slot}`) }));

// They must have the expected size, and userdata the expected place, which the file system in it names
export function checkLayout(table, partitions) {
  for (const want of partitions) {
    const have = table.parts.get(want.name);
    if (!have || (want.name === 'userdata' ? have.first !== want.first || have.sectors < want.sectors : have.sectors !== want.sectors))
      throw new PhoneError(`The partition ${want.name} of this phone is not as a Pixel 3a has it${have ? ` (${have.first}+${have.sectors})` : ''}.`);
  }
}

const blank = d => d.every(b => b === 0) || d.every(b => b === 0xff);
// The phone will start from the slot of LiberNT, so the programs that run before LiberNT have to be there. A phone that never got an update can lack some.
const EARLY = ['xbl', 'xbl_config', 'abl', 'tz', 'hyp', 'aop', 'keymaster', 'cmnlib', 'cmnlib64', 'devcfg', 'qupfw', 'dtbo', 'vbmeta'];

export async function checkStart(phone, table, slot) {
  const other = slot === 'a' ? 'b' : 'a';
  for (const name of EARLY) {
    const mine = table.parts.get(`${name}_${slot}`), theirs = table.parts.get(`${name}_${other}`);
    if (!mine || !theirs) throw new PhoneError(`This phone has no partition ${name}_${mine ? other : slot}.`);
    if (blank(await phone.read(mine.first, 8)) && !blank(await phone.read(theirs.first, 8)))
      throw Object.assign(new PhoneError(`Slot ${slot.toUpperCase()} of this phone has no start programs (${name}_${slot} is empty).`), { help: 'android' });
  }
}

// LiberNT copies the firmware at its first start from Android in the other slot: vendor, modem and persist. The list in its system partition
// tells where vendor is: inside of the partition vendor with Google's Android, or of system with others
export async function checkAndroid(phone, table, slot) {
  const fail = what => { throw Object.assign(new PhoneError(`Slot ${slot.toUpperCase()} of this phone holds no complete Android (${what}).`), { help: 'android' }); };
  const system = table.parts.get(`system_${slot}`), modem = table.parts.get(`modem_${slot}`), persist = table.parts.get('persist');
  const boot = table.parts.get(`boot_${slot}`);
  if (!system || !modem || !persist || !boot) fail('partitions are missing');
  // Android's kernel gets a command line from its image, the U-Boot of LiberNT does not
  const head = await phone.read(boot.first, 2);
  if (new TextDecoder().decode(head.subarray(0, 8)) !== 'ANDROID!' || !head[64]) fail('it does not start Android');
  const geometry = view(await phone.read(system.first + 8, 1));
  const limit = geometry.getUint32(40, true), slots = geometry.getUint32(44, true);
  if (geometry.getUint32(0, true) !== 0x616c4467 || limit < 128 || limit > 0x40000 || limit % 512 || !slots || slots > 4) fail('no list of its partitions');
  const d = await phone.read(system.first + 24, limit / 512), v = view(d), u = at => v.getUint32(at, true);
  const size = u(8), table4 = i => ({ at: size + u(80 + 12 * i), count: u(84 + 12 * i), each: u(88 + 12 * i) });
  if (u(0) !== 0x414c5030 || size < 128 || size > limit) fail('its list of partitions is damaged');
  const [partitions, extents, , devices] = [0, 1, 2, 3].map(table4);
  const name = at => new TextDecoder().decode(d.subarray(at, at + 36)).replace(/\0.*$/, '');
  for (const t of [partitions, extents, devices]) if (t.at + t.count * t.each > d.byteLength) fail('its list of partitions is damaged');
  let vendor;
  for (let i = 0; i < partitions.count && !vendor; i++) {
    const at = partitions.at + i * partitions.each;
    if (name(at) + (u(at + 36) & 2 ? `_${slot}` : '') !== `vendor_${slot}` || !u(at + 44) || u(at + 40) >= extents.count) continue;
    const e = extents.at + u(at + 40) * extents.each, device = devices.at + u(e + 20) * devices.each;
    if (u(e + 8) !== 0 || u(e + 20) >= devices.count) fail('vendor has an unknown form');
    const holder = table.parts.get(name(device + 24) + (u(device + 60) & 1 ? `_${slot}` : ''));
    const first = Number(v.getBigUint64(e + 12, true)), sectors = Number(v.getBigUint64(e, true));
    if (!holder || first + sectors > holder.sectors) fail('vendor has no valid place');
    vendor = holder.first + first;
  }
  if (!vendor) fail('vendor is missing');
  const ext4 = async at => view(await phone.read(at + 2, 1)).getUint16(56, true) === EXT4;
  if (!await ext4(vendor)) fail('vendor is damaged');
  if (!await ext4(persist.first)) fail('persist is damaged');
  if (view(await phone.read(modem.first, 1)).getUint16(510, true) !== 0xaa55) fail('modem is damaged');
}

// The boot files name the partition and the disk that LiberNT starts from: put in those of this phone
export function personalize(piece, data, partition, table) {
  for (const [kind, id] of [['partition', table.parts.get('userdata').id], ['disk', table.disk]])
    for (const at of partition.ids?.[kind] ?? []) {
      const here = at - piece.at * 512;
      if (here < 0 || here + 16 > data.byteLength) continue;
      if (!new TextDecoder().decode(data.subarray(here, here + 16)).startsWith('LIBERNT-')) throw new Error('The boot files are not the expected ones.');
      data.set(id, here);
    }
}

const TABLES = (() => {
  const t = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; t[0][i] = c; }
  for (let i = 0; i < 256; i++) for (let k = 1; k < 8; k++) t[k][i] = (t[k - 1][i] >>> 8) ^ t[0][t[k - 1][i] & 255];
  return t;
})();
export function crc32(d) {
  const [a, b, c, e, f, g, h, i] = TABLES, words = new Uint32Array(d.buffer, d.byteOffset, d.byteLength >>> 2); // little-endian, as all browsers
  let crc = 0xffffffff, n = 0;
  for (; n + 1 < words.length; n += 2) {
    const x = crc ^ words[n], y = words[n + 1];
    crc = i[x & 255] ^ h[(x >>> 8) & 255] ^ g[(x >>> 16) & 255] ^ f[x >>> 24] ^ e[y & 255] ^ c[(y >>> 8) & 255] ^ b[(y >>> 16) & 255] ^ a[y >>> 24];
  }
  for (let k = n * 4; k < d.byteLength; k++) crc = (crc >>> 8) ^ a[(crc ^ d[k]) & 255];
  return ~crc >>> 0;
}
