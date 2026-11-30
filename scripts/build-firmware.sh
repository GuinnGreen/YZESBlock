#!/bin/bash
# Build firmware/YZES5016B for Arduino Nano (ATmega328P) using arduino-cli (recommended)
# or a standard Arduino AVR installation passed via ARDUINO_ROOT.
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v arduino-cli >/dev/null 2>&1; then
  OUT=firmware/build
  rm -rf "$OUT"
  arduino-cli compile --fqbn arduino:avr:nano --output-dir "$OUT" firmware/YZES5016B
  cp "$OUT/YZES5016B.ino.hex" firmware/YZES5016B.hex
  rm -rf "$OUT"
  shasum -a 256 firmware/YZES5016B.hex
  exit 0
fi

if [ -z "${ARDUINO_ROOT:-}" ]; then
  echo "請安裝 arduino-cli（brew install arduino-cli）或設定 ARDUINO_ROOT 指向 Arduino AVR SDK 目錄。" >&2
  exit 1
fi

CORE="$ARDUINO_ROOT/hardware/arduino/avr/cores/arduino"
VARIANT="$ARDUINO_ROOT/hardware/arduino/avr/variants/eightanaloginputs"
HW="$ARDUINO_ROOT/hardware/arduino/avr/libraries"
LIB="$ARDUINO_ROOT/libraries"
BIN=${AVR_BIN:-$(ls -d /opt/homebrew/opt/avr-gcc@*/bin 2>/dev/null | tail -1)}
[ -n "$BIN" ] && BIN="$BIN/"
BU=${AVR_BINUTILS:-$(ls -d /opt/homebrew/opt/avr-binutils/bin 2>/dev/null | tail -1)}
[ -n "$BU" ] && BU="$BU/"
OUT=firmware/build
rm -rf "$OUT"; mkdir -p "$OUT/obj"
FLAGS="-Os -w -ffunction-sections -fdata-sections -flto -mmcu=atmega328p -DF_CPU=16000000L -DARDUINO=10805 -DARDUINO_AVR_NANO -DARDUINO_ARCH_AVR"
INC="-I$CORE -I$VARIANT -I$HW/EEPROM/src -I$HW/Wire/src -I$HW/Wire/src/utility -I$LIB/Servo/src -I$LIB/LedControl/src -I$LIB/WS2812 -I$LIB/SSD1306Ascii/src"
n=0
for f in "$CORE"/*.c "$CORE"/*.cpp "$CORE"/*.S "$HW"/Wire/src/*.cpp "$HW"/Wire/src/utility/*.c \
         "$LIB"/Servo/src/avr/*.cpp "$LIB"/LedControl/src/*.cpp "$LIB"/WS2812/*.cpp "$LIB"/SSD1306Ascii/src/*.cpp; do
  n=$((n+1)); o="$OUT/obj/$n.o"
  case "$f" in
    *.c) "${BIN}avr-gcc" $FLAGS -std=gnu11 $INC -c "$f" -o "$o" ;;
    *.S) "${BIN}avr-gcc" $FLAGS -x assembler-with-cpp $INC -c "$f" -o "$o" ;;
    *)   "${BIN}avr-g++" $FLAGS -std=gnu++11 -fpermissive -fno-exceptions -fno-threadsafe-statics $INC -c "$f" -o "$o" ;;
  esac
done
"${BIN}avr-g++" $FLAGS -std=gnu++11 -fpermissive -fno-exceptions -fno-threadsafe-statics $INC -x c++ -c firmware/YZES5016B/YZES5016B.ino -o "$OUT/obj/sketch.o"
"${BIN}avr-gcc" $FLAGS -fuse-linker-plugin -Wl,--gc-sections -o "$OUT/YZES5016B.elf" "$OUT"/obj/*.o -lm
"${BU}avr-objcopy" -O ihex -R .eeprom "$OUT/YZES5016B.elf" firmware/YZES5016B.hex
"${BU}avr-size" "$OUT/YZES5016B.elf"
rm -rf "$OUT"
shasum -a 256 firmware/YZES5016B.hex
