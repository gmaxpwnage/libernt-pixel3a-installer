#!/bin/bash
# The two U-Boot images of the installer: OUT/uboot-ram.img runs from memory and writes the storage, OUT/uboot-boot.img goes to boot_b.
# usage: P=/path/to/libernt-pixel3a-layout CROSS_COMPILE=aarch64-none-linux-gnu- build-uboot.sh outdir
# Takes the committed branch sargo of $P/u-boot/src and u-boot.patch from here. tools/mkboot.sh needs probe/stock0.dtb, see docs/booting.md.
set -e
: "${P:?}" "${CROSS_COMPILE:?}"; export CROSS_COMPILE
mkdir -p "$1"; OUT=$(realpath "$1"); HERE=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git -C "$P/u-boot/src" rev-parse HEAD > "$OUT/commit-u-boot"
git -C "$P/u-boot/src" archive HEAD | tar -x -C "$T"; cd "$T"; patch -s -p1 < "$HERE/u-boot.patch"
one() { local o=$1; shift; mkdir -p "$o"
  make O="$o" qcom_defconfig google-pixel.config qcom-phone.config sargo-probe.config sargo-log-readout.config "$@" > "$o.log" 2>&1 &&
  make O="$o" -j"$(( ($(nproc) + 1) / 2 ))" DEVICE_TREE=qcom/sdm670-google-sargo u-boot.bin >> "$o.log" 2>&1 || { tail -20 "$o.log"; return 1; }; }
one out-ram & A=$!; one out-boot sargo-onboard.config & B=$!; wait $A; wait $B
"$P/tools/mkboot.sh" "$T/out-ram/u-boot.bin" "$OUT/uboot-ram.img"; "$P/tools/mkboot.sh" "$T/out-boot/u-boot.bin" "$OUT/uboot-boot.img"
