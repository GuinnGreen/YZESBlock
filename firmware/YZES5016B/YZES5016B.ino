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
// The editor recognises this firmware by capability 60 in the "G 1" reply instead.
static const char VERSION[] PROGMEM = "Arduino:3.1.0";
static const char CAPS[] PROGMEM = "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60";
static const int BOARD_TAG = 920;       // EEPROM cell holding the board type (5 = 5016B)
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
      i2c();
      Wire.beginTransmission(0x23); Wire.write(0x10); Wire.endTransmission();
      delay(180);
      unsigned int raw = 0;
      if (Wire.requestFrom(0x23, 2) == 2) { raw = Wire.read(); raw = (raw << 8) | Wire.read(); }
      Serial.print((unsigned int)(raw / 1.2)); Serial.print(F("\r\n")); return;
    }
    case 33: {
      long a = num();
      Serial.print((a >= 0 && a < (long)EEPROM.length()) ? EEPROM.read(a) : 0); Serial.print(F("\r\n")); return;
    }
    case 48: {
      Serial.print(F("00000000000000000000")); Serial.print(EEPROM.read(BOARD_TAG)); Serial.print(F("\r\n")); return;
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
  switch (id) {
    case 11: { uint8_t pin = num(); long v = num(); pinMode(pin, OUTPUT); digitalWrite(pin, v ? HIGH : LOW); break; }
    case 13: { uint8_t pin = num(); long v = num(); pinMode(pin, OUTPUT); analogWrite(pin, constrain(v, 0, 255)); break; }
    case 16: break;                                   // bridge heartbeat
    case 21: {
      uint8_t pin = num(); long deg = num();
      int8_t slot = servoPin[0] == pin ? 0 : servoPin[1] == pin ? 1 : servoPin[0] < 0 ? 0 : 1;
      if (servoPin[slot] != pin) { servos[slot].detach(); servos[slot].attach(pin); servoPin[slot] = pin; }
      servos[slot].write(constrain(deg, 0, 180));
      break;
    }
    case 31: { uint8_t pin = num(); long f = num(); long ms = num(); if (f > 0) tone(pin, f, ms); else noTone(pin); break; }
    case 32: { long a = num(); long v = num(); if (a >= 0 && a < (long)EEPROM.length()) EEPROM.update(a, (uint8_t)v); break; }
    case 44: {
      uint8_t din = num(), cs = num(), clk = num(); long dev = num(); long count = num();
      while (*cursor == ' ') cursor++;
      count = constrain(count, 1, 8);
      if (!matrix || matrixPins[0] != din || matrixPins[1] != cs || matrixPins[2] != clk || matrixPins[3] != count) {
        delete matrix;
        matrix = new LedControl(din, clk, cs, count);
        matrixPins[0] = din; matrixPins[1] = cs; matrixPins[2] = clk; matrixPins[3] = count;
        for (uint8_t d = 0; d < count; d++) { matrix->shutdown(d, false); matrix->setIntensity(d, 8); }
      }
      if (dev >= 0 && dev < count)
        for (uint8_t row = 0; row < 8; row++) {
          int8_t hi = hexval(cursor[row * 2]), lo = hi < 0 ? -1 : hexval(cursor[row * 2 + 1]);
          if (lo < 0) break;
          matrix->setRow(dev, row, (hi << 4) | lo);
        }
      break;
    }
    case 45: {
      uint8_t pin = num(); long index = num(); long total = num();
      cRGB c; c.r = (uint8_t)num(); c.g = (uint8_t)num(); c.b = (uint8_t)num();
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
      break;
    }
    case 47: { uint8_t pin = num(); long f = num(); if (f > 0) tone(pin, f); else noTone(pin); break; }
    case 50: { uint8_t pin = num(); noTone(pin); pinMode(pin, OUTPUT); digitalWrite(pin, HIGH); break; }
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
    case 90: {
      uint8_t dir = num(), pwm = num(); long speed = num();   // constrain() is a macro: never pass num() to it
      speed = constrain(speed, -255, 255);
      pinMode(dir, OUTPUT); pinMode(pwm, OUTPUT);
      digitalWrite(dir, speed < 0 ? HIGH : LOW);
      analogWrite(pwm, speed < 0 ? 255 + speed : speed);
      break;
    }
    default: err(); return;
  }
  ok();
}

void setup() { Serial.begin(115200); }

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
}
