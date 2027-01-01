# LiberNT installer for the Pixel 3a

**[Open the installer](https://gmaxpwnage.github.io/libernt-pixel3a-installer/)** in Chrome or Edge on a computer. It installs
[LiberNT](https://github.com/LiberNT/LiberNT) on a Google Pixel 3a over USB, without any other program.

> **Not tried on a real phone yet.** The page passes its tests against a simulated phone, and the image starts in an emulator. It erases the phone.

## What it does

1. Downloads everything (about 450 MB) and checks it, before the phone is touched.
2. Starts U-Boot from the phone's memory with `fastboot boot`.
3. Checks the phone, which only reads: the partitions lie where they are expected, slot A holds a complete Android, and slot B has its start programs.
4. Writes `vendor_b` (boot files), `userdata` (drive C:) and `boot_b` (U-Boot), reads them back and compares them.
5. Makes slot B the active one and restarts.

Nothing else is written, except for the marks of the boot slots in the partition table. The installer erases only whole erase groups inside of a partition.
Android stays in slot A, because LiberNT copies the phone's firmware from there at its first start. "Go back to Android" on the page makes slot A active and erases `userdata`.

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

To publish a new version: build, run `test/run.py release-dir`, and make a release with the files from `pack.py`. The workflow then puts them on the page.

## License and sources

The installer is GPL-2.0-or-later, see [LICENSE](LICENSE). `manifest.json` of each release names the commits it was built from:
[LiberNT](https://github.com/gmaxpwnage/LiberNT/tree/sargo), [Mesa](https://github.com/gmaxpwnage/libernt-mesa/tree/sargo) and
[U-Boot](https://github.com/gmaxpwnage/u-boot/tree/sargo) with the patch from here. The boot images also carry the device tree of Google's kernel for the
phone (GPL-2.0, [source](https://android.googlesource.com/kernel/msm)), without which the phone's bootloader refuses them.

Written with Claude (Anthropic) in Claude Code.
