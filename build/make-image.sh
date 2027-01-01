#!/bin/bash
# LiberNT for the web installer: OUT/vendor_b.img (boot files, FAT) and OUT/userdata.img (drive C:, NTFS), the same for every phone.
# They hold no firmware (LiberNT takes it from the phone's own Android at the first start) and no IDs of a phone: the boot store
# has the marks LIBERNT-PART-ID! and LIBERNT-DISK-ID!, which the installer replaces with the IDs of the phone it writes to.
# usage: P=/path/to/libernt-pixel3a-layout make-image.sh outdir [extra.inf ...]
set -e
: "${P:?set P to the folder that holds libernt/ and tools/, see docs/building.md of libernt-pixel3a}"
mkdir -p "$1"; OUT=$(realpath "$1"); shift; cd "$P"; P=$PWD; export TREE=release
# Smaller than userdata of the phone this was made on, so that phones with a slightly smaller storage chip can take it. Whole pieces of 64 MB.
START=17359872; SECTORS=$((776 * 131072))
O=$P/libernt/output-Clang-arm64-release; H=$O/host-tools/bin; B=$P/toolchain/home/.local/opt/rosbe/llvm/bin; D=$OUT/work; mkdir -p $D/hives
tools/build-target.sh bootmgfw winload preinstall_files preinstall_list bootloaderstandardbcd > $D/build.log 2>&1 || { tail $D/build.log; exit 1; }
if grep -E '^(QCA_BT|QCOM_ADRENO|QCOM_FINGERPRINT|QCOM_MODEM)_FIRMWARE_DIR:PATH=.|^QCOM_SENSOR_SETTINGS_DIR:PATH=.' $O/CMakeCache.txt; then echo "this build contains firmware: never share it"; exit 1; fi
python3 -I - $O/bootloader/image/standard/bcd.inf $D/bcd.inf <<'E2'
import re, sys
z = bytes(8); dev = z + z + bytes([6, 0, 0, 0, 0, 0, 0, 0, 0x48, 0, 0, 0, 0, 0, 0, 0]) + b'LIBERNT-PART-ID!' + z + b'LIBERNT-DISK-ID!' + z + z
t, n = re.subn(r'(\{354fa6e5-[^\n]*\\(?:11|21)000001","Element",0x1,)[^\n]*', lambda m: m[1] + ','.join('%02x' % b for b in dev), open(sys.argv[1]).read())
assert n == 2, n
open(sys.argv[2], 'w').write(t)
E2
$H/utf16le $D/bcd.inf $D/bcd16.inf; $H/mkhive -h:BCD -u -d:$D $D/bcd16.inf > $D/bcd.log
rm -f $OUT/vendor_b.img $OUT/userdata.img
EFI=$(ls $O/bootloader/bootmgfw.efi $O/bootloader/*/bootmgfw.efi 2>/dev/null | head -1)
$H/fatten $OUT/vendor_b.img -format 1572864 fat32 LIBERNTBOOT -mkdir EFI -mkdir EFI/BOOT -mkdir EFI/LiberNT -mkdir EFI/LiberNT/Boot \
  -add $EFI EFI/BOOT/bootaa64.efi -add $EFI EFI/LiberNT/Boot/bootmgfw.efi -add $D/BCD EFI/LiberNT/Boot/BCD
(cd $O; $H/mkhive -h:SYSTEM,SOFTWARE,DEFAULT,SAM,SECURITY -d:$D/hives boot/bootdata/registry.inf $P/libernt/image/data/{preinstall,caroots,app_launcher,hiveinst}.inf boot/bootdata/comreg.inf "$@" > $D/hives.log 2>&1) || { tail -5 $D/hives.log; exit 1; }
R=""; for h in system software default sam security; do R="$R Windows/system32/config/$h=$D/hives/$h"; done
for f in d3d10umd/adrenod3d wgl/mesa_gallium; do
  # Keep the packaged ARM64X ICD when FEX is enabled.
  if [ "$f" = wgl/mesa_gallium ] && grep -qx ENABLE_FEX_ARM64EC:BOOL=ON "$O/CMakeCache.txt"; then continue; fi
  n=${f#*/}.dll; cp $O/dll/opengl/mesa_gallium/mesa-source/cmake-build/src/gallium/targets/$f.dll $D/$n; $B/llvm-strip --strip-debug $D/$n; $H/pefixup --checksum $D/$n; R="$R Windows/system32/$n=$D/$n"; done
cp $O/boot/preinstall.effective.lst $D/files.lst
for r in $R; do grep -v -i -F "${r%%=*}=" $D/files.lst > $D/files.new || :; mv $D/files.new $D/files.lst; echo "$r" >> $D/files.lst; done
# Setup would offer to grow drive C:, which rewrites the partition table. The phone's table must stay as it is (and LiberNT cannot
# write to it there), so the tool stays out and setup skips that page.
grep -v -i '/lntexpandstorage\.exe=' $D/files.lst > $D/files.new; mv $D/files.new $D/files.lst
python3 tools/check-free.py $D/files.lst
$H/ntfsimg --format $OUT/userdata.img $SECTORS $START 8 LiberNT > $D/ntfs.log
$H/ntfsimg --short-names --addfiles $OUT/userdata.img $D/files.lst >> $D/ntfs.log
$H/ntfsimg --apply-security $OUT/userdata.img libernt/image/data/filesecurity.txt >> $D/ntfs.log
$H/ntfsimg --check $OUT/userdata.img | tail -1
[ $(stat -c %s $OUT/vendor_b.img) = $((1572864 * 512)) ] && [ $(stat -c %s $OUT/userdata.img) = $((SECTORS * 512)) ] || { echo "wrong size"; exit 1; }
git -C libernt rev-parse HEAD > $OUT/commit-libernt; git -C libernt/submodules/mesa rev-parse HEAD > $OUT/commit-mesa
ls -ls $OUT/*.img
