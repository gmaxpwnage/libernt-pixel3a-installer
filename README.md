# LiberNT installer for the Pixel 3a

**[Open the installer](https://gmaxpwnage.github.io/libernt-pixel3a-installer/)** in Chrome or Edge on a computer. It installs
[LiberNT](https://github.com/LiberNT/LiberNT) on a Google Pixel 3a over USB, without any other program.

> **It erases the phone.** The installer has been used on one real Pixel 3a so far.

## What it does

1. Downloads everything (about 450 MB) and checks it, before the phone is touched.
2. Starts U-Boot from the phone's memory with `fastboot boot`. It only reads: which slot holds a complete Android, whether the other slot has its start programs,
   and the partition table. The IDs of the phone's disk and partition also come from there, because the phone's bootloader does not tell them.
   LiberNT goes into the slot that Android does not use.
3. Returns to the phone's own bootloader, which does all the writing with the usual fastboot commands: `flash:vendor_a` or `_b` (boot files), `erase:userdata` and
   `flash:userdata` (drive C:, as Android sparse images), `flash:boot_a` or `_b` (U-Boot).
4. Compares the vendor and boot partitions with `oem sha1sum`. The bootloader gives no checksums of `userdata`; there it only reports whether writing worked.
5. Makes the slot of LiberNT the active one and restarts.

Three things about the bootloader (read from the code of b4s4-0.4-8048689): it leaves the vendor partitions to Android's fastbootd unless `oem allow-flash-super` came before, and it
answers `OKAY` to a sparse image before it writes it. A failure is only reported to the next sparse image, so the page ends each piece with one that holds no data.
It also changes raw boot images: if the command line or the OS version in the header is empty, as in U-Boot's, it fills them in from the boot partition of the active slot. It leaves
sparse images alone, so the page sends U-Boot as one.

Android stays in its slot, because LiberNT copies the phone's firmware from there at its first start. "Go back to Android" on the page finds that slot, erases `userdata` and
makes the slot active. U-Boot reads its own slot from the command line of the phone's bootloader, and lets LiberNT write only to `vendor` of that slot and `userdata`.

The images hold no firmware of Google or Qualcomm and no data of a phone. The page puts the IDs of the phone's disk and partition into the boot files while it
installs. U-Boot takes the addresses of the radios from the phone's own bootloader.

## Files

| Path | Contents |
|---|---|
| `site/` | the page: `fastboot.js` (USB), `phone.js` (checks), `app.js` (steps) |
| `build/make-image.sh`, `build/build-uboot.sh` | build the images from the layout that [libernt-pixel3a](https://github.com/gmaxpwnage/libernt-pixel3a/blob/main/docs/building.md) describes |
| `build/u-boot.patch` | what the U-Boot of the installer adds to the [fork](https://github.com/gmaxpwnage/u-boot/tree/sargo) |
| `build/pack.py` | makes the files of a release |
| `test/run.py` | runs the page in Chromium against a simulated phone (`test/phone.js`) |

To publish a new version: build, run `test/run.py release-dir`, and make a release with the files from `pack.py`. Then push to `main` or run
`gh workflow run Pages --ref main`, which puts the files of the newest release on the page. The run that the release starts by itself is refused, because only
`main` may deploy.

## License and sources

The installer is GPL-2.0-or-later, see [LICENSE](LICENSE). `manifest.json` of each release names the commits it was built from:
[LiberNT](https://github.com/gmaxpwnage/LiberNT/tree/sargo), [Mesa](https://github.com/gmaxpwnage/libernt-mesa/tree/sargo) and
[U-Boot](https://github.com/gmaxpwnage/u-boot/tree/sargo) with the patch from here. The boot images also carry the device tree of Google's kernel for the
phone (GPL-2.0, [source](https://android.googlesource.com/kernel/msm)), without which the phone's bootloader refuses them.

Written with Claude (Anthropic) in Claude Code.
