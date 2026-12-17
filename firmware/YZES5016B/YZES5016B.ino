// YZES 5016B firmware: serial-protocol compatible with the commands of NKNUNano 3.1.0 that the
// YZES BLOCK "電控板" blocks use, plus S 60 (draw a bitmap strip on the 128x32 OLED) so the
// editor can show Traditional Chinese rendered on the computer.
//
// Reply formats, pin behaviour and edge cases were matched against the original NKNUNano.hex
// running in a simulator (see firmware/README.md). 115200 8N1, one "\r\n" reply per command.
#include <Arduino.h>
#include <EEPROM.h>
#include <Servo.h>
#include <Wire.h>
#include <LedControl.h>
#include <WS2812.h>
#include <SSD1306Ascii.h>
#include <SSD1306AsciiWire.h>

// Kept at 3.1.0: the Windows bridge refuses a board whose version it does not expect.
// The editor recognises this firmware by capability 60 (OLED bitmap) and 70 (standalone VM) in "G 1".
static const char VERSION[] PROGMEM = "Arduino:3.1.0";
static const char CAPS[] PROGMEM = "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70,72";
static const int BOARD_TAG = 920;       // EEPROM cell holding the board type (5 = 5016B)
static const uint16_t VM_EE_BASE = 0;   // EEPROM 0..899 reserved for standalone bytecode
static const uint16_t VM_EE_MAX = 900;  // Strict ceiling below BOARD_TAG (920)
static const uint16_t VM_HDR_SIZE = 8;
static const uint16_t VM_CODE_MAX = VM_EE_MAX - VM_HDR_SIZE;
static const uint8_t MAX_LEDS = 16;
static const uint8_t LINE_MAX = 200;    // S 60 with 64 columns is 141 characters

static char line[LINE_MAX + 1];
static uint8_t lineLen = 0;
static bool overflow = false;

static Servo servos[2];
static int8_t servoPin[2] = {-1, -1};
static WS2812 strip(MAX_LEDS);
static int8_t stripPin = -1;
static uint8_t stripCount = MAX_LEDS;
static LedControl *matrix = NULL;
static uint8_t matrixPins[4] = {0, 0, 0, 0};
static SSD1306AsciiWire oled;
static uint8_t oledAddr = 0;
static bool wireReady = false;
static unsigned long dhtAt = 0;
static uint8_t dhtPin = 255;
static float dhtT = NAN, dhtH = NAN;

static char *cursor;
// Missing numbers read as 0, like the original's sscanf leaving its defaults.
static long num(uint8_t base = 10) {
  while (*cursor == ' ') cursor++;
  char *end;
  long v = strtol(cursor, &end, base);
  cursor = end;
  return v;
}
static void ok() { Serial.print(F("OK\r\n")); }
static void err() { Serial.print(F("ERR\r\n")); }
static void i2c() {
  if (wireReady) return;
  Wire.begin();
  Wire.setClock(400000L);
  wireReady = true;
}
static void useOled(uint8_t addr) {
  if (addr == oledAddr) return;
  i2c();
  oled.begin(&Adafruit128x32, addr);   // also clears the screen, as the original does
  oled.setFont(Adafruit5x7);
  oledAddr = addr;
}
static int8_t hexval(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  c |= 0x20;
  return (c >= 'a' && c <= 'f') ? c - 'a' + 10 : -1;
}

// DHT11: one sample serves both T and H for two seconds (the sensor cannot be read faster).
static void readDht(uint8_t pin) {
  if (pin == dhtPin && dhtAt && millis() - dhtAt < 2000) return;
  uint8_t data[5] = {0, 0, 0, 0, 0};
  dhtPin = pin; dhtAt = millis() | 1; dhtT = dhtH = NAN;
  pinMode(pin, OUTPUT); digitalWrite(pin, LOW); delay(20);
  pinMode(pin, INPUT_PULLUP); delayMicroseconds(40);
  if (!pulseIn(pin, HIGH, 1000)) return;               // 80 us response pulse
  for (uint8_t i = 0; i < 40; i++) {
    unsigned long w = pulseIn(pin, HIGH, 1000);
    if (!w) return;
    data[i / 8] <<= 1;
    if (w > 45) data[i / 8] |= 1;
  }
  if (((data[0] + data[1] + data[2] + data[3]) & 0xff) != data[4]) return;
  dhtH = data[0] + data[1] * 0.1;
  dhtT = data[2] + data[3] * 0.1;
}
static unsigned long echoMicros(uint8_t trig, uint8_t echo) {
  pinMode(trig, OUTPUT); digitalWrite(trig, LOW); delayMicroseconds(4);
  digitalWrite(trig, HIGH); delayMicroseconds(10); digitalWrite(trig, LOW);
  pinMode(echo, INPUT);
  return pulseIn(echo, HIGH, 30000UL);
}
static unsigned int readLight() {
  i2c();
  Wire.beginTransmission(0x23); Wire.write(0x10); Wire.endTransmission();
  delay(180);
  unsigned int raw = 0;
  if (Wire.requestFrom(0x23, 2) == 2) { raw = Wire.read(); raw = (raw << 8) | Wire.read(); }
  return (unsigned int)(raw / 1.2);
}
static void silencePin(uint8_t pin) {
  noTone(pin); pinMode(pin, OUTPUT); digitalWrite(pin, HIGH);
}
static void setServoPin(uint8_t pin, long deg) {
  int8_t slot = servoPin[0] == pin ? 0 : servoPin[1] == pin ? 1 : servoPin[0] < 0 ? 0 : 1;
  if (servoPin[slot] != pin) { servos[slot].detach(); servos[slot].attach(pin); servoPin[slot] = pin; }
  servos[slot].write(constrain(deg, 0, 180));
}
static void setMotorPins(uint8_t dir, uint8_t pwm, long speed) {
  speed = constrain(speed, -255, 255);
  pinMode(dir, OUTPUT); pinMode(pwm, OUTPUT);
  digitalWrite(dir, speed < 0 ? HIGH : LOW);
  analogWrite(pwm, speed < 0 ? 255 + speed : speed);
}
static void setStripColor(uint8_t pin, long index, long total, uint8_t r, uint8_t g, uint8_t b) {
  cRGB c; c.r = r; c.g = g; c.b = b;
  if (stripPin != pin) { strip.setOutput(pin); stripPin = pin; }
  total = constrain(total, 1, MAX_LEDS);
  if (total != stripCount) {
    // ChangeNum reallocates and the allocator overwrites the first bytes: keep the colours.
    cRGB keep[MAX_LEDS];
    for (uint8_t i = 0; i < MAX_LEDS; i++) keep[i] = strip.get_crgb_at(i);
    strip.ChangeNum(total);
    for (uint8_t i = 0; i < total; i++) strip.set_crgb_at(i, keep[i]);
    stripCount = total;
  }
  if (index == -1) for (uint8_t i = 0; i < total; i++) strip.set_crgb_at(i, c);
  else if (index >= 0 && index < total) strip.set_crgb_at(index, c);
  strip.sync();
}
static void setMatrixRows(uint8_t din, uint8_t cs, uint8_t clk, long dev, long count, const uint8_t rows[8]) {
  count = constrain(count, 1, 8);
  if (!matrix || matrixPins[0] != din || matrixPins[1] != cs || matrixPins[2] != clk || matrixPins[3] != count) {
    delete matrix;
    matrix = new LedControl(din, clk, cs, count);
    matrixPins[0] = din; matrixPins[1] = cs; matrixPins[2] = clk; matrixPins[3] = count;
    for (uint8_t d = 0; d < count; d++) { matrix->shutdown(d, false); matrix->setIntensity(d, 8); }
  }
  if (dev >= 0 && dev < count)
    for (uint8_t row = 0; row < 8; row++) matrix->setRow(dev, row, rows[row]);
}

// --- Standalone Bytecode VM (EEPROM 0..899, never touches BOARD_TAG at 920) ---
static float vmStack[16];
static float vmVars[16];
static uint8_t vmSp = 0;
static uint16_t vmPc = 0;
static uint16_t vmLen = 0;
static bool vmRunning = false;
static bool vmWaiting = false;
static bool vmBeepActive = false;
static uint8_t vmBeepPin = 8;
static bool vmQuno = false;           // EEPROM 920 == 6, read once when the program starts        // pin silenced when a BEEP / BEEP_PIN wait ends
static unsigned long vmWaitUntil = 0;

static inline void vmPush(float v) {
  if (vmSp < 16) vmStack[vmSp++] = v;
}
static inline float vmPop() {
  return vmSp ? vmStack[--vmSp] : 0.0f;
}
static uint8_t vmReadU8() {
  if (vmPc >= vmLen) { vmRunning = false; return 0; }
  return EEPROM.read(VM_EE_BASE + VM_HDR_SIZE + vmPc++);
}
static uint16_t vmReadU16() {
  uint8_t lo = vmReadU8();
  uint8_t hi = vmReadU8();
  return (uint16_t)lo | ((uint16_t)hi << 8);
}
static float vmReadF32() {
  union { uint8_t b[4]; float f; } u;
  for (uint8_t i = 0; i < 4; i++) u.b[i] = vmReadU8();
  return u.f;
}
static uint16_t vmChecksum(uint16_t codeLen) {
  uint16_t s1 = 0, s2 = 0;
  for (uint16_t i = 2; i < 6; i++) {
    s1 = (s1 + EEPROM.read(VM_EE_BASE + i)) % 255;
    s2 = (s2 + s1) % 255;
  }
  for (uint16_t i = 0; i < codeLen; i++) {
    s1 = (s1 + EEPROM.read(VM_EE_BASE + VM_HDR_SIZE + i)) % 255;
    s2 = (s2 + s1) % 255;
  }
  return (s2 << 8) | s1;
}
static bool vmValidate(uint16_t *outLen, uint8_t *outFlags) {
  if (EEPROM.read(VM_EE_BASE + 0) != 0x59 || EEPROM.read(VM_EE_BASE + 1) != 0x5A) return false;
  if (EEPROM.read(VM_EE_BASE + 2) != 0x01) return false;
  uint8_t flags = EEPROM.read(VM_EE_BASE + 3);
  uint16_t len = (uint16_t)EEPROM.read(VM_EE_BASE + 4) | ((uint16_t)EEPROM.read(VM_EE_BASE + 5) << 8);
  if (len == 0 || len > VM_CODE_MAX) return false;
  uint16_t stored = (uint16_t)EEPROM.read(VM_EE_BASE + 6) | ((uint16_t)EEPROM.read(VM_EE_BASE + 7) << 8);
  if (stored != vmChecksum(len)) return false;
  if (outLen) *outLen = len;
  if (outFlags) *outFlags = flags;
  return true;
}
static void vmStop(bool quietHardware) {
  vmRunning = false;
  vmWaiting = false;
  if (EEPROM.read(BOARD_TAG) == 6) {
    // Quno: D2/D4 are the on-board buttons and must never be driven; buzzer D3, RGB D10/D9/D11.
    if (vmBeepActive) { noTone(vmBeepPin); vmBeepActive = false; }
    if (quietHardware) {
      noTone(3);
      analogWrite(9, 0); analogWrite(10, 0); analogWrite(11, 0);
    }
    return;
  }
  if (vmBeepActive) { silencePin(vmBeepPin); vmBeepActive = false; }
  if (quietHardware) {
    setMotorPins(2, 3, 0);
    silencePin(8);
  }
}
static bool vmStart() {
  uint16_t len = 0;
  if (!vmValidate(&len, NULL)) { vmStop(false); return false; }
  vmStop(false);
  vmSp = 0;
  vmPc = 0;
  vmLen = len;
  vmQuno = EEPROM.read(BOARD_TAG) == 6;
  for (uint8_t i = 0; i < 16; i++) vmVars[i] = 0.0f;
  vmRunning = true;
  return true;
}
static void vmStep() {
  if (!vmRunning) return;
  if (vmWaiting) {
    if ((long)(millis() - vmWaitUntil) >= 0) {
      vmWaiting = false;
      if (vmBeepActive) {
        if (EEPROM.read(BOARD_TAG) == 6) noTone(vmBeepPin); else silencePin(vmBeepPin);
        vmBeepActive = false;
      }
    }
    return;
  }
  if (vmPc >= vmLen) { vmStop(false); return; }
  uint8_t op = vmReadU8();
  // Safety net on a Quno: the 5016B hardware ops use fixed pins (WS2812 on D4, motor on D2/D3),
  // and D2/D4 are Quno buttons that must never be driven.
  if (vmQuno && op >= 0x30 && op <= 0x47) { vmStop(true); return; }
  if (vmQuno && (op == 0x50 || op == 0x53 || op == 0x54 || op == 0x56 || op == 0x57)) {
    uint8_t p = EEPROM.read(VM_EE_BASE + VM_HDR_SIZE + vmPc);
    if (p == 2 || p == 4) { vmStop(true); return; }
  }
  switch (op) {
    case 0x01: vmPush((float)(int16_t)vmReadU16()); break;
    case 0x02: vmPush(vmReadF32()); break;
    case 0x03: vmPop(); break;
    case 0x04: { uint8_t i = vmReadU8(); vmPush(i < 16 ? vmVars[i] : 0.0f); break; }
    case 0x05: { uint8_t i = vmReadU8(); float v = vmPop(); if (i < 16) vmVars[i] = v; break; }
    case 0x06: { uint8_t i = vmReadU8(); float v = vmPop(); if (i < 16) vmVars[i] += v; break; }
    case 0x10: { float b = vmPop(), a = vmPop(); vmPush(a + b); break; }
    case 0x11: { float b = vmPop(), a = vmPop(); vmPush(a - b); break; }
    case 0x12: { float b = vmPop(), a = vmPop(); vmPush(a * b); break; }
    case 0x13: { float b = vmPop(), a = vmPop(); vmPush(b != 0.0f ? a / b : 0.0f); break; }
    case 0x14: {
      float b = vmPop(), a = vmPop();
      if (b == 0.0f) { vmPush(0.0f); break; }
      float r = fmod(a, b);
      if ((r < 0 && b > 0) || (r > 0 && b < 0)) r += b;
      vmPush(r);
      break;
    }
    case 0x15: { float b = vmPop(), a = vmPop(); vmPush(fabs(a - b) < 1e-4f ? 1.0f : 0.0f); break; }
    case 0x16: { float b = vmPop(), a = vmPop(); vmPush(a < b ? 1.0f : 0.0f); break; }
    case 0x17: { float b = vmPop(), a = vmPop(); vmPush(a > b ? 1.0f : 0.0f); break; }
    case 0x18: { float b = vmPop(), a = vmPop(); vmPush((a != 0.0f && b != 0.0f) ? 1.0f : 0.0f); break; }
    case 0x19: { float b = vmPop(), a = vmPop(); vmPush((a != 0.0f || b != 0.0f) ? 1.0f : 0.0f); break; }
    case 0x1A: { float a = vmPop(); vmPush(a == 0.0f ? 1.0f : 0.0f); break; }
    case 0x1B: {
      long hi = (long)vmPop(), lo = (long)vmPop();
      if (lo > hi) { long t = lo; lo = hi; hi = t; }
      vmPush((float)random(lo, hi + 1));
      break;
    }
    case 0x1C: vmPush(round(vmPop())); break;
    case 0x1D: vmPush(fabs(vmPop())); break;
    case 0x1E: vmPush(floor(vmPop())); break;
    case 0x1F: vmPush(ceil(vmPop())); break;
    case 0x20: { uint16_t a = vmReadU16(); if (a <= vmLen) vmPc = a; else vmStop(false); break; }
    case 0x21: { uint16_t a = vmReadU16(); if (vmPop() == 0.0f) { if (a <= vmLen) vmPc = a; else vmStop(false); } break; }
    case 0x22: {
      long ms = (long)vmPop();
      if (ms > 0) { vmWaitUntil = millis() + (unsigned long)ms; vmWaiting = true; }
      break;
    }
    case 0x23: vmStop(false); break;
    case 0x30: {
      long bv = (long)vmPop();
      long gv = (long)vmPop();
      long rv = (long)vmPop();
      long idx = (long)vmPop();
      uint8_t b = (uint8_t)constrain(bv, 0, 255);
      uint8_t g = (uint8_t)constrain(gv, 0, 255);
      uint8_t r = (uint8_t)constrain(rv, 0, 255);
      setStripColor(4, idx, 8, r, g, b);
      break;
    }
    case 0x31: setStripColor(4, -1, 8, 0, 0, 0); break;
    case 0x32: {
      uint8_t rows[8];
      for (uint8_t i = 0; i < 8; i++) rows[i] = vmReadU8();
      setMatrixRows(12, 10, 11, 0, 1, rows);
      break;
    }
    case 0x33: {
      uint8_t zeros[8] = {0, 0, 0, 0, 0, 0, 0, 0};
      setMatrixRows(12, 10, 11, 0, 1, zeros);
      break;
    }
    case 0x34: {
      uint8_t row = vmReadU8();
      uint8_t len = vmReadU8();
      useOled(0x3C);
      if (row >= 1 && row <= 4) {
        oled.setCursor(0, row - 1);
        for (uint8_t i = 0; i < len; i++) {
          char c = (char)vmReadU8();
          if (i < 21) oled.write(c);
        }
        oled.clearToEOL();
      } else {
        for (uint8_t i = 0; i < len; i++) vmReadU8();
      }
      break;
    }
    case 0x35: {
      uint8_t row = vmReadU8();
      float v = vmPop();
      useOled(0x3C);
      if (row >= 1 && row <= 4) {
        oled.setCursor(0, row - 1);
        if (fabs(v - round(v)) < 1e-4f) oled.print((long)round(v));
        else oled.print(v, 2);
        oled.clearToEOL();
      }
      break;
    }
    case 0x36: useOled(0x3C); oled.clear(); break;
    case 0x37: {
      long ms = (long)vmPop();
      long freq = (long)vmPop();
      if (freq > 0) tone(8, (unsigned int)freq); else silencePin(8);
      if (ms > 0) {
        vmWaitUntil = millis() + (unsigned long)ms;
        vmWaiting = true;
        vmBeepActive = true;
        vmBeepPin = 8;
      } else {
        silencePin(8);
      }
      break;
    }
    case 0x38: { long freq = (long)vmPop(); if (freq > 0) tone(8, (unsigned int)freq); else silencePin(8); break; }
    case 0x39: silencePin(8); break;
    case 0x3A: setServoPin(6, (long)vmPop()); break;
    case 0x3B: setMotorPins(2, 3, (long)vmPop()); break;
    case 0x40: {
      unsigned long us = echoMicros(16, 17);
      vmPush(us == 0 ? 999.0f : us / 57.0f);
      break;
    }
    case 0x41: readDht(5); vmPush(isnan(dhtT) ? 0.0f : dhtT); break;
    case 0x42: readDht(5); vmPush(isnan(dhtH) ? 0.0f : dhtH); break;
    case 0x43: vmPush((float)readLight()); break;
    case 0x44: vmPush((float)analogRead(14)); break;
    case 0x45: vmPush((float)analogRead(15)); break;
    case 0x46: pinMode(7, INPUT_PULLUP); delayMicroseconds(20); vmPush(!digitalRead(7) ? 1.0f : 0.0f); break;
    case 0x47: vmPush((float)analogRead(20)); break;
    // Pin-addressed ops (capability 72): the pin is an immediate byte, values come from the stack.
    case 0x50: { uint8_t p = vmReadU8(); bool v = vmPop() != 0.0f; pinMode(p, OUTPUT); digitalWrite(p, v ? HIGH : LOW); break; }
    case 0x51: {
      uint8_t p = vmReadU8();
      uint8_t pullup = vmReadU8();
      if (pullup) { pinMode(p, INPUT_PULLUP); delayMicroseconds(20); vmPush(!digitalRead(p) ? 1.0f : 0.0f); }
      else { pinMode(p, INPUT); vmPush(digitalRead(p) ? 1.0f : 0.0f); }
      break;
    }
    case 0x52: { uint8_t p = vmReadU8(); vmPush((float)analogRead(p)); break; }
    case 0x53: { uint8_t p = vmReadU8(); long v = (long)vmPop(); analogWrite(p, (int)constrain(v, 0, 255)); break; }
    case 0x54: { uint8_t p = vmReadU8(); long freq = (long)vmPop(); if (freq > 0) tone(p, (unsigned int)freq); else noTone(p); break; }
    case 0x55: { uint8_t p = vmReadU8(); noTone(p); break; }
    case 0x56: {
      uint8_t p = vmReadU8();
      long ms = (long)vmPop();
      long freq = (long)vmPop();
      if (freq > 0) tone(p, (unsigned int)freq); else noTone(p);
      if (ms > 0) {
        vmWaitUntil = millis() + (unsigned long)ms;
        vmWaiting = true;
        vmBeepActive = true;
        vmBeepPin = p;
      } else {
        noTone(p);
      }
      break;
    }
    case 0x57: { uint8_t p = vmReadU8(); setServoPin(p, (long)vmPop()); break; }
    case 0x58: {
      uint8_t trig = vmReadU8();
      uint8_t echo = vmReadU8();
      unsigned long us = echoMicros(trig, echo);
      float cm = us / 57.0f;
      vmPush(us == 0 || cm >= 200.0f ? 999.0f : cm);  // same "no echo" value as the editor (NO_ECHO_CM)
      break;
    }
    default: vmStop(false); break;
  }
}

static void get(int id) {
  switch (id) {
    case 1: {
      Serial.print((const __FlashStringHelper *)CAPS);
      Serial.print(':'); Serial.print(EEPROM.read(BOARD_TAG)); Serial.print(F("\r\n"));
      return;
    }
    case 10: Serial.print((const __FlashStringHelper *)VERSION); Serial.print(F("\r\n")); return;
    case 12: {
      uint8_t pin = num(); long floating = num();
      // Like the original: with the pull-up (argument 0) the reading is inverted, so a button
      // wired to ground reports 1 while pressed.
      pinMode(pin, floating ? INPUT : INPUT_PULLUP);
      delayMicroseconds(20);
      Serial.print(floating ? digitalRead(pin) : !digitalRead(pin)); Serial.print(F("\r\n")); return;
    }
    case 14: Serial.print(analogRead((uint8_t)num())); Serial.print(F("\r\n")); return;
    case 25: {
      uint8_t pin = num();
      while (*cursor == ' ') cursor++;
      char which = *cursor;
      readDht(pin);
      Serial.print(which == 'H' ? dhtH : dhtT, 2); Serial.print(F("\r\n")); return;
    }
    case 26: {
      Serial.print(readLight()); Serial.print(F("\r\n")); return;
    }
    case 33: {
      long a = num();
      Serial.print((a >= 0 && a < (long)EEPROM.length()) ? EEPROM.read(a) : 0); Serial.print(F("\r\n")); return;
    }
    case 48: {
      Serial.print(F("00000000000000000000")); Serial.print(EEPROM.read(BOARD_TAG)); Serial.print(F("\r\n")); return;
    }
    case 70: {
      uint16_t len = 0;
      bool valid = vmValidate(&len, NULL);
      Serial.print(valid ? 1 : 0); Serial.print(',');
      Serial.print(vmRunning ? 1 : 0); Serial.print(',');
      Serial.print(valid ? len : 0); Serial.print(F("\r\n"));
      return;
    }
    case 91: {
      uint8_t trig = num(), echo = num();
      Serial.print(echoMicros(trig, echo) / 57.0, 2); Serial.print(F("\r\n")); return;
    }
    case 92: {
      uint8_t trig = num(), echo = num();
      Serial.print(echoMicros(trig, echo)); Serial.print(F("\r\n")); return;
    }
  }
  err();
}

static void set(int id) {
  // Any interactive hardware command pauses standalone execution so tethered mode takes over cleanly.
  if (vmRunning && id != 16 && id != 71) vmStop(false);
  switch (id) {
    case 11: { uint8_t pin = num(); long v = num(); pinMode(pin, OUTPUT); digitalWrite(pin, v ? HIGH : LOW); break; }
    case 13: { uint8_t pin = num(); long v = num(); pinMode(pin, OUTPUT); analogWrite(pin, constrain(v, 0, 255)); break; }
    case 16: break;                                   // bridge heartbeat
    case 21: { uint8_t pin = num(); long deg = num(); setServoPin(pin, deg); break; }
    case 31: { uint8_t pin = num(); long f = num(); long ms = num(); if (f > 0) tone(pin, f, ms); else noTone(pin); break; }
    case 32: { long a = num(); long v = num(); if (a >= 0 && a < (long)EEPROM.length()) EEPROM.update(a, (uint8_t)v); break; }
    case 44: {
      uint8_t din = num(), cs = num(), clk = num(); long dev = num(); long count = num();
      while (*cursor == ' ') cursor++;
      uint8_t rows[8] = {0, 0, 0, 0, 0, 0, 0, 0};
      uint8_t n = 0;
      for (uint8_t row = 0; row < 8; row++) {
        int8_t hi = hexval(cursor[row * 2]), lo = hi < 0 ? -1 : hexval(cursor[row * 2 + 1]);
        if (lo < 0) break;
        rows[row] = (hi << 4) | lo;
        n++;
      }
      if (n == 8) {
        setMatrixRows(din, cs, clk, dev, count, rows);
      } else {
        count = constrain(count, 1, 8);
        if (!matrix || matrixPins[0] != din || matrixPins[1] != cs || matrixPins[2] != clk || matrixPins[3] != count) {
          delete matrix;
          matrix = new LedControl(din, clk, cs, count);
          matrixPins[0] = din; matrixPins[1] = cs; matrixPins[2] = clk; matrixPins[3] = count;
          for (uint8_t d = 0; d < count; d++) { matrix->shutdown(d, false); matrix->setIntensity(d, 8); }
        }
        if (dev >= 0 && dev < count)
          for (uint8_t row = 0; row < n; row++) matrix->setRow(dev, row, rows[row]);
      }
      break;
    }
    case 45: {
      uint8_t pin = num(); long index = num(); long total = num();
      uint8_t r = (uint8_t)num(), g = (uint8_t)num(), b = (uint8_t)num();
      setStripColor(pin, index, total, r, g, b);
      break;
    }
    case 47: { uint8_t pin = num(); long f = num(); if (f > 0) tone(pin, f); else noTone(pin); break; }
    case 50: { silencePin((uint8_t)num()); break; }
    case 54: {
      long row = num(), col = num(); uint8_t addr = num(16);
      while (*cursor == ' ') cursor++;
      useOled(addr);
      if (row >= 1 && row <= 4 && col >= 1 && col <= 21) {
        oled.setCursor((col - 1) * 6, row - 1);
        while (*cursor) oled.write(*cursor++);          // the library clips at the right edge
        oled.clearToEOL();
      }
      break;
    }
    case 55: { num(); uint8_t addr = num(16); useOled(addr); oled.clear(); break; }
    case 60: {
      // S 60 x page addr hex...: each byte is one 8-pixel column, bit 0 at the top.
      long x = num(), page = num(); uint8_t addr = num(16);
      while (*cursor == ' ') cursor++;
      if (x < 0 || x > 127 || page < 0 || page > 3) { err(); return; }
      useOled(addr);
      oled.setCursor(x, page);
      for (; x < 128; x++, cursor += 2) {
        int8_t hi = hexval(cursor[0]), lo = hi < 0 ? -1 : hexval(cursor[1]);
        if (lo < 0) break;
        oled.ssd1306WriteRam((hi << 4) | lo);
      }
      break;
    }
    case 70: {
      // S 70 offset hex...: write standalone bytecode chunk into EEPROM 0..899
      long off = num();
      while (*cursor == ' ') cursor++;
      if (off < 0 || off >= (long)VM_EE_MAX) { err(); return; }
      vmStop(false);
      uint16_t addr = (uint16_t)off;
      uint8_t wrote = 0;
      while (cursor[0] && cursor[1]) {
        int8_t hi = hexval(cursor[0]), lo = hexval(cursor[1]);
        if (hi < 0 || lo < 0 || addr >= VM_EE_MAX) { err(); return; }
        EEPROM.update(VM_EE_BASE + addr++, (uint8_t)((hi << 4) | lo));
        cursor += 2;
        wrote++;
      }
      if (*cursor || wrote == 0) { err(); return; }
      break;
    }
    case 71: {
      // S 71 mode: 0 = stop, 1 = start/run from EEPROM, 2 = clear standalone program
      long mode = num();
      if (mode == 0) {
        vmStop(true);
      } else if (mode == 1) {
        if (!vmStart()) { err(); return; }
      } else if (mode == 2) {
        vmStop(true);
        EEPROM.update(VM_EE_BASE + 0, 0xFF);
        EEPROM.update(VM_EE_BASE + 1, 0xFF);
      } else {
        err(); return;
      }
      break;
    }
    case 90: {
      uint8_t dir = num(), pwm = num(); long speed = num();   // constrain() is a macro: never pass num() to it
      setMotorPins(dir, pwm, speed);
      break;
    }
    default: err(); return;
  }
  ok();
}

void setup() {
  Serial.begin(115200);
  randomSeed(analogRead(A3));
  uint8_t flags = 0;
  if (vmValidate(NULL, &flags) && (flags & 0x01)) {
    vmStart();
  }
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (lineLen < LINE_MAX) line[lineLen++] = c; else overflow = true;
      continue;
    }
    line[lineLen] = 0;
    bool bad = overflow || lineLen < 3 || (line[0] != 'G' && line[0] != 'S') || line[1] != ' ';
    lineLen = 0; overflow = false;
    if (bad) { err(); continue; }
    cursor = line + 1;
    while (*cursor == ' ') cursor++;
    if (*cursor < '0' || *cursor > '9') { err(); continue; }
    int id = num();
    if (line[0] == 'G') get(id); else set(id);
  }
  if (vmRunning) vmStep();
}
