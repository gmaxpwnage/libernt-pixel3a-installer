// The steps of the installation
// SPDX-License-Identifier: GPL-2.0-or-later
import { Fastboot, Loader, FILTER, ConnectionError, FastbootError, sleep } from './fastboot.js';
import { PhoneError, parseTable, checkLayout, inSlot, checkStart, checkAndroid, personalize, crc32 } from './phone.js';

const $ = id => document.getElementById(id), usb = navigator.usb, IMAGES = 'images/';
let phone, serial, active, manifest, busy = false, lines = [];

function log(t) {
  lines.push(`${new Date().toTimeString().slice(0, 8)} ${t}`);
  $('log').textContent = lines.join('\n');
}

// --- What the page shows
function show(step, html, main, second) {
  for (const li of $('steps').children) li.className = li.dataset.step === step ? 'now' : '';
  for (const li of $('steps').children) { if (li.className) break; li.className = 'past'; }
  $('view').innerHTML = html; $('work').hidden = true; $('problem').hidden = true;
  for (const [id, b] of [['main', main], ['second', second]]) {
    $(id).hidden = !b; $(id).disabled = false;
    if (b) { $(id).textContent = b[0]; $(id).onclick = () => act(b[1]); }
  }
}
function problem(t) { $('problem').textContent = t; $('problem').hidden = false; }
function status(t, part) {
  $('work').hidden = false;
  if ($('status').textContent !== t) $('status').textContent = t;
  if (part === undefined) $('bar').removeAttribute('value'); else $('bar').value = part;
}
async function act(f) {
  if (busy) return;
  busy = true; $('problem').hidden = true; $('main').disabled = $('second').disabled = $('android').disabled = true;
  try { await f(); }
  catch (e) { explain(e); }
  finally { busy = false; $('main').disabled = !!$('agree') && !$('agree').checked; $('second').disabled = $('android').disabled = false; }
}
function explain(e) {
  if (e.name === 'NotFoundError') return; // the list of devices was closed
  log(`Problem: ${e.stack ?? e}`); console.error(e);
  $('work').hidden = true;
  let t = e.message;
  if (e.blocked) t += '\nClose programs that use the phone, such as adb or Android Studio, and plug the phone in again. See "The phone does not show up" below.';
  else if (e.help === 'android') t += '\nInstall Android 12 with Google’s Android Flash Tool (flash.android.com), let it start once, and come back. Nothing was changed on the phone.';
  else if (e instanceof PhoneError) t += '\nNothing was changed on the phone.';
  problem(t);
}

// --- The connection
async function attach(device, kind = Fastboot) {
  const p = new kind(device, log);
  await p.open();
  p.version = await p.getvar('version-bootloader');
  p.isLoader = p.version.startsWith('U-Boot');
  return p;
}
async function choose() { // needs a click
  if (phone) await phone.close();
  phone = null;
  const device = await usb.requestDevice({ filters: [FILTER] });
  phone = await attach(device);
  serial = phone.isLoader ? undefined : device.serialNumber;
  log(`Connected: ${phone.version}`);
  return phone;
}
// Waits for the phone to come back as the loader or the bootloader. The browser may ask again, as for a new device.
async function comeBack(loader, what = '') {
  const kind = loader ? Loader : Fastboot, right = p => p.isLoader === loader, end = Date.now() + 15000;
  await phone.close(); phone = null;
  const attempt = async device => {
    const p = await attach(device, kind);
    if (right(p)) return p;
    await p.close();
  };
  await sleep(1500);
  while (Date.now() < end) {
    for (const d of await usb.getDevices()) {
      if (d.vendorId !== FILTER.vendorId) continue;
      try { const p = await attempt(d); if (p) { log(`Back: ${p.version}`); return phone = p; } } catch (e) { log(`Not yet: ${e.message}`); }
    }
    await sleep(700);
  }
  status(`${what} Click "Connect again" and choose the phone once more.`.trim());
  for (;;) {
    await new Promise(go => { $('main').textContent = 'Connect again'; $('main').hidden = $('main').disabled = false; $('main').onclick = go; });
    $('problem').hidden = true;
    try {
      const p = await attempt(await usb.requestDevice({ filters: [FILTER] }));
      if (p) { $('main').hidden = true; return phone = p; }
      problem('The phone has not restarted yet. Wait a few seconds and try again.');
    } catch (e) { if (e.name !== 'NotFoundError') explain(e); $('work').hidden = false; }
  }
}

// --- Steps
async function start() {
  show('connect', `<h2>Before you start</h2>
    <ul><li>A Google <b>Pixel 3a</b>, not the 3a XL, with its battery at least half full.</li>
    <li>On the phone, in Android: <b>Settings → About phone</b>, tap <b>Build number</b> seven times. Then <b>System → Developer options</b>, turn on <b>OEM unlocking</b>. This needs an internet connection, and phones sold by some carriers do not allow it.</li>
    <li>Turn the phone off. Hold <b>Power</b> and <b>Volume down</b> until the screen with the Android robot appears.</li>
    <li>Connect the phone to this computer with a USB cable.</li></ul>
    <label><input type="checkbox" id="agree"><span>I understand that <b>everything on the phone is erased</b>, and that this is a test version which comes without any warranty.</span></label>`,
    ['Connect phone', connect]);
  $('main').disabled = true;
  $('agree').onchange = () => { $('main').disabled = !$('agree').checked; };
}

async function connect() {
  await choose();
  await inspect();
}

async function inspect() {
  if (phone.isLoader) { // an installation was interrupted: the loader still runs on the phone
    phone = await attach(phone.device, Loader);
    return ready('The phone is still waiting from an earlier attempt.');
  }
  const product = await phone.getvar('product');
  if (product !== 'sargo') {
    const other = product === 'bonito' ? 'This is a Pixel 3a XL.' : `This phone calls itself "${product || 'unknown'}".`;
    throw new PhoneError(`${other} Only the Pixel 3a works.`);
  }
  active = await phone.getvar('current-slot');
  log(`Slot ${active}, battery ${await phone.getvar('battery-voltage')} mV`);
  if (await phone.getvar('unlocked') !== 'yes') return unlock();
  if (await phone.getvar('battery-soc-ok') === 'no') throw new PhoneError('The battery is too low. Charge the phone first.');
  ready();
}

function unlock() {
  show('unlock', `<h2>Unlock the bootloader</h2>
    <p>The phone only starts other systems after this. It <b>erases everything on the phone</b>.</p>
    <p>After you click, the phone asks for confirmation: press a volume key until it shows <b>Unlock the bootloader</b>, then press Power.</p>`,
    ['Unlock', async () => {
      try { await phone.command('flashing unlock', { ms: 120000 }); }
      catch (e) {
        if (e instanceof FastbootError) throw new Error(`The phone refused: ${e.message}\nStart Android, connect it to the internet and turn on "OEM unlocking" in the developer options. If the switch is gray, the phone cannot be unlocked.`);
        log(`After the unlock command: ${e.message}`); // it can restart at once
      }
      confirmUnlock();
    }], ['It is unlocked already', connect]);
}
function confirmUnlock() {
  show('unlock', `<h2>Confirm on the phone</h2>
    <p>Press a volume key until the phone shows <b>Unlock the bootloader</b>, then press Power. The phone restarts.</p>
    <p>If Android starts, turn the phone off and hold <b>Power</b> and <b>Volume down</b> again. When the bootloader shows <b>Device state: unlocked</b>, continue.</p>`,
    ['Continue', connect]);
}

function ready(note = 'This is a Pixel 3a, and it is unlocked.') {
  const size = manifest.partitions.flatMap(p => p.pieces).reduce((n, p) => n + p.fileSize, 0);
  show('install', `<h2>Ready to install</h2><p>${note}</p>
    <p>This downloads ${Math.round(size / 1e6)} MB, erases the phone and installs LiberNT. Leave the cable connected and this page open.</p>`, ['Install LiberNT', install]);
}

const hex = d => [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
async function fetchChecked(item, progress) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(IMAGES + item.file);
      if (!r.ok) throw new Error(`the server answers ${r.status}`);
      const parts = []; let size = 0;
      for (const reader = r.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); size += value.byteLength; progress(size);
      }
      const blob = new Blob(parts);
      if (hex(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())) !== item.sha256) throw new Error('the file arrived damaged');
      return blob;
    } catch (e) {
      log(`${item.file}, attempt ${attempt}: ${e.message}`);
      if (attempt === 4) throw new Error(`Downloading ${item.file} failed: ${e.message}.\nCheck the internet connection and try again. Nothing was changed on the phone.`);
      await sleep(attempt * 2000);
    }
  }
}
const unpack = async blob => new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

// Starts U-Boot in the phone's memory, which only reads: the partition table with its IDs, and in which slots a complete Android is.
// Then the phone returns to its own bootloader. choose gets what was found and decides before that, its answer comes back as choice.
async function look(loader, choose) {
  if (!phone.isLoader) {
    status('Starting the loader on the phone');
    await phone.download(new Uint8Array(await loader.arrayBuffer()));
    await phone.leave('boot');
    await comeBack(true);
  }
  await phone.prepare();
  status('Checking the phone');
  const table = parseTable(await phone.read(0, 34)), androids = [];
  let choice, problem;
  for (const slot of active === 'b' ? ['b', 'a'] : ['a', 'b']) { // the one in use first
    try { await checkAndroid(phone, table, slot); androids.push(slot); }
    catch (e) { if (!(e instanceof PhoneError)) throw e; log(e.message); }
  }
  try {
    if (!androids.length) throw Object.assign(new PhoneError('This phone holds no complete Android.'), { help: 'android' });
    choice = await choose(table, androids);
  } catch (e) { if (!(e instanceof PhoneError)) throw e; problem = e; }
  status('Returning to the bootloader'); // also after a problem, so that the phone is ready for what has to be done
  await phone.toBootloader();
  await comeBack(false, 'The phone is in its bootloader again.');
  if (problem) throw problem;
  if (await phone.getvar('product') !== 'sargo' || (serial && phone.device.serialNumber !== serial)) throw new PhoneError('This is another phone than before.');
  return { table, choice };
}

async function install() {
  const leave = e => { e.preventDefault(); e.returnValue = ''; };
  let lock, changed = false;
  addEventListener('beforeunload', leave);
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
    $('main').hidden = true;
    $('view').innerHTML = '<h2>Installing</h2><p>Leave the cable connected and this page open.</p>';

    // 1. Everything is on this computer before the phone is touched
    const pieces = manifest.partitions.flatMap(p => p.pieces), files = new Map(), total = [manifest.loader, ...pieces].reduce((n, p) => n + p.fileSize, 0);
    let have = 0;
    for (const item of [manifest.loader, ...pieces]) {
      files.set(item.file, await fetchChecked(item, n => status(`Downloading: ${Math.round((have + n) / 1e6)} of ${Math.round(total / 1e6)} MB`, (have + n) / total)));
      have += item.fileSize;
    }

    // 2. Look at the phone, and choose the slot that Android does not use
    const { table, choice: target } = await look(files.get(manifest.loader.file), async (table, androids) => {
      const slots = manifest.slots ?? ['b']; // U-Boot of older releases only starts from slot B
      let problem;
      for (const android of androids) {
        const slot = android === 'a' ? 'b' : 'a';
        if (!slots.includes(slot)) { problem ??= new PhoneError(`Android is in slot B of this phone, and this release only works with Android in slot A.`); continue; }
        try { await checkStart(phone, table, slot); checkLayout(table, inSlot(manifest, slot)); return slot; }
        catch (e) { if (!(e instanceof PhoneError)) throw e; log(e.message); problem = e; }
      }
      throw problem;
    });
    const partitions = inSlot(manifest, target);
    log(`Android is in slot ${target === 'a' ? 'B' : 'A'}, LiberNT goes into slot ${target.toUpperCase()}`);

    // 3. The phone's own bootloader does all the writing
    const limit = parseInt(await phone.getvar('max-download-size')) || 0x10000000;
    // Without this, the bootloader leaves the vendor partition to Android's fastbootd
    try { await phone.command('oem allow-flash-super'); } catch (e) { if (!(e instanceof FastbootError)) throw e; log(`allow-flash-super: ${e.message}`); }

    // 4. Write. U-Boot comes last: until then the slot does not start LiberNT.
    const bytes = pieces.reduce((n, p) => n + p.size, 0);
    let written = 0;
    for (const part of partitions) {
      const size = part.sectors * 512, whole = part.name.startsWith('boot_');
      if (part.name === 'userdata') { status('Erasing'); await phone.command('erase:userdata', { ms: 180000 }); }
      for (const piece of part.pieces) {
        let data = await unpack(files.get(piece.file)), at = piece.at * 512;
        if (data.byteLength !== piece.size || crc32(data) !== piece.crc32) throw new Error(`${piece.file} did not unpack correctly.`);
        personalize(piece, data, part, table);
        const progress = n => { const now = written + Math.min(n, piece.size); status(`Writing: ${now >> 20} of ${bytes >> 20} MB`, now / bytes); };
        try {
          // The complete boot partition, so that nothing of the old one stays behind. Sparse as well: the bootloader fills gaps
          // in the header of a raw boot image, such as U-Boot's empty command line, from the boot partition of the active slot.
          if (whole) { const all = new Uint8Array(size); all.set(data, at); data = all; at = 0; }
          await phone.flash(part.name, size, at, data, limit, progress);
        } catch (e) {
          if (!changed && e instanceof FastbootError && /fastbootd|not allowed/i.test(e.message))
            throw Object.assign(new PhoneError(`The phone's bootloader does not accept the boot files (${e.message}).`), { help: 'android' });
          changed = true;
          throw e instanceof FastbootError ? new Error(`The phone could not write ${part.name}: ${e.message}`) : e;
        }
        changed = true;
        written += piece.size;
        if (part.name === 'userdata') continue; // the bootloader gives no checksums of it
        status(`Checking ${part.name}`);
        const have = await phone.sha1(part.name, at, data.byteLength);
        if (!have) log(`No checksum of ${part.name}`);
        else if (have !== hex(await crypto.subtle.digest('SHA-1', data))) throw new Error(`The phone's storage returns other data than was written (${part.name}).`);
      }
    }

    // 5. Start from the slot of LiberNT
    status('Restarting the phone');
    await phone.command(`set_active:${target}`);
    log(`Slot ${await phone.getvar('current-slot')}`);
    await phone.leave('reboot');
    await phone.close(); phone = null;
    log('Installed');
    finished();
  } catch (e) {
    await phone?.close(); phone = null;
    explain(e);
    if (changed) $('problem').textContent += '\nThe phone is not broken, but it has no complete system now.';
    $('view').innerHTML = '<h2>The installation stopped</h2><p>Hold <b>Power</b> and <b>Volume down</b> on the phone until the bootloader appears, check the cable, and start again.</p>';
    $('main').hidden = false; $('main').textContent = 'Connect phone'; $('main').onclick = () => act(connect);
  } finally {
    removeEventListener('beforeunload', leave);
    await lock?.release().catch(() => {});
  }
}

function finished() {
  show('done', `<h2>LiberNT is installed</h2>
    <p>The phone starts it now. You can disconnect the cable.</p>
    <ul><li>The first start can take several minutes. LiberNT copies the firmware from the phone's Android and <b>restarts once by itself</b>.</li>
    <li>Then it asks for your language, a name and a password.</li>
    <li>The bootloader warns at every start that the phone is unlocked. That is normal.</li>
    <li>If calls do not work at first, restart the phone once.</li>
    <li><b>Never lock the bootloader again while LiberNT is installed.</b> The phone would not start any more. Go back to Android first.</li></ul>`);
}

function offerAndroid() {
  show('connect', `<h2>Go back to Android</h2><p>This <b>erases LiberNT and all files on the phone</b>. Show the bootloader on the phone: hold <b>Power</b> and <b>Volume down</b> until the screen with the Android robot appears. Then connect the cable.</p>`,
    ['Erase LiberNT and start Android', backToAndroid], ['Cancel', start]);
  $('card').scrollIntoView({ block: 'center' });
}
async function backToAndroid() {
  await choose();
  active = undefined;
  if (phone.isLoader) phone = await attach(phone.device, Loader);
  else if (await phone.getvar('product') !== 'sargo') throw new PhoneError('This is not a Pixel 3a.');
  show('done', '<h2>Going back to Android</h2><p>Leave the cable connected.</p>');
  const loader = await fetchChecked(manifest.loader, () => status('Downloading'));
  const { choice } = await look(loader, async (table, androids) => androids[0]);
  status('Erasing');
  await phone.command('erase:userdata', { ms: 180000 });
  await phone.command('erase:metadata', { ms: 30000 });
  await phone.command(`set_active:${choice}`);
  await phone.leave('reboot');
  await phone.close(); phone = null;
  show('done', '<h2>Android starts</h2><p>It sets itself up like a new phone. You can lock the bootloader again only after you have installed Android anew with Google’s Android Flash Tool, because one slot still holds parts of LiberNT.</p>');
}

// --- Begin
$('android').onclick = () => { if (!busy) offerAndroid(); };
$('copy').onclick = () => navigator.clipboard.writeText(lines.join('\n'));
if (!usb) show('connect', '<h2>This browser cannot reach USB devices</h2><p>Open this page in <b>Chrome</b>, <b>Edge</b> or another Chromium browser on a computer.</p>');
else {
  try {
    const r = await fetch(`${IMAGES}manifest.json`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`the server answers ${r.status}`);
    manifest = await r.json();
    if (manifest.format !== 1) throw new Error('this page is outdated, reload it');
    $('version').textContent = `LiberNT ${manifest.version}.`;
    usb.addEventListener('disconnect', e => { if (phone?.device === e.device) log('The phone disconnected'); });
    start(); $('android').disabled = false;
  } catch (e) { show('connect', '<h2>The installer could not load</h2>', ['Try again', async () => location.reload()]); problem(e.message); }
}
