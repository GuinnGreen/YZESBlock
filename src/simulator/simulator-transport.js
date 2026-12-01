// Built-in 5016B hardware simulator implementing the exact serial command protocol of YZES5016B.ino,
// including S 54 (5x7 ASCII OLED), S 55 (clear OLED), and S 60 (16px Traditional Chinese bitmap OLED).

// Standard Adafruit 5x7 printable ASCII font (0x20..0x7E), 5 bytes per glyph, LSB at top.
const FONT_5X7_HEX =
  '0000000000' + '00005f0000' + '0007000700' + '147f147f14' + '242a7f2a12' + '2313086462' +
  '3649552250' + '0005030000' + '001c224100' + '0041221c00' + '14083e0814' + '08083e0808' +
  '0050300000' + '0808080808' + '0060600000' + '2010080402' + '3e5149453e' + '00427f4000' +
  '4261514946' + '2141454b31' + '1814127f10' + '2745454539' + '3c4a494930' + '0171090503' +
  '3649494936' + '064949291e' + '0036360000' + '0056360000' + '0814224100' + '1414141414' +
  '0041221408' + '0201510906' + '324979413e' + '7e1111117e' + '7f49494936' + '3e41414122' +
  '7f4141221c' + '7f49494941' + '7f09090901' + '3e4149497a' + '7f0808087f' + '00417f4100' +
  '2040413f01' + '7f08142241' + '7f40404040' + '7f020c027f' + '7f0408107f' + '3e4141413e' +
  '7f09090906' + '3e4151215e' + '7f09192946' + '4649494931' + '01017f0101' + '3f4040403f' +
  '1f2040201f' + '3f4038403f' + '6314081463' + '0708700807' + '6151494543' + '007f414100' +
  '0204081020' + '0041417f00' + '0402010204' + '4040404040' + '0001020400' + '2054545478' +
  '7f48444438' + '3844444420' + '384444487f' + '3854545418' + '087e090102' + '0c5252523e' +
  '7f08040478' + '00447d4000' + '2040443d00' + '7f10284400' + '00417f4000' + '7c0418047c' +
  '7c08040478' + '3844444438' + '7c14141408' + '081414187c' + '7c08040408' + '4854545420' +
  '043f444020' + '3c4040207c' + '1c2040201c' + '3c4030403c' + '4428102844' + '0c5050503c' +
  '4464544c44' + '0008364100' + '00007f0000' + '0041360800' + '1008081008';

const FONT_5X7 = new Uint8Array(FONT_5X7_HEX.length / 2);
for (let i = 0; i < FONT_5X7.length; i++) {
  FONT_5X7[i] = Number.parseInt(FONT_5X7_HEX.slice(i * 2, i * 2 + 2), 16);
}

export class SimulatorTransport {
  constructor() {
    this.listeners = new Set();
    this.eeprom = new Uint8Array(1024).fill(255);
    this.eeprom[920] = 5; // 5016B board tag
    this.sensors = {
      distance: 25.0,
      noEcho: false,
      temperature: 26.0,
      humidity: 55.0,
      light: 300,
      x: 512,
      y: 512,
      joystickPressed: false,
      hall: 512,
    };
    this.reset();
  }

  reset() {
    this.leds = Array.from({length: 8}, () => [0, 0, 0]);
    this.matrixRows = new Uint8Array(8);
    this.oledPages = Array.from({length: 4}, () => new Uint8Array(128));
    this.oledInitialized = false;
    this.servoAngle = 90;
    this.motorSpeed = 0; // -255..255
    this.buzzerFreq = 0;
    this.digitalPins = new Map();
    this.pwmPins = new Map();
    this.standaloneRunning = false;
    this._emit();
  }

  _inspectStandaloneEeprom() {
    if (this.eeprom[0] !== 0x59 || this.eeprom[1] !== 0x5a || this.eeprom[2] !== 0x01) {
      return { valid: false, length: 0 };
    }
    const len = this.eeprom[4] | (this.eeprom[5] << 8);
    if (len === 0 || len > 892) return { valid: false, length: 0 };
    let s1 = 0;
    let s2 = 0;
    for (let i = 2; i < 6; i++) {
      s1 = (s1 + this.eeprom[i]) % 255;
      s2 = (s2 + s1) % 255;
    }
    for (let i = 0; i < len; i++) {
      s1 = (s1 + this.eeprom[8 + i]) % 255;
      s2 = (s2 + s1) % 255;
    }
    const stored = this.eeprom[6] | (this.eeprom[7] << 8);
    return { valid: stored === ((s2 << 8) | s1), length: len };
  }

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _emit() {
    const snapshot = this.getState();
    for (const fn of this.listeners) fn(snapshot);
  }

  setSensor(name, value) {
    if (!(name in this.sensors)) throw Error(`未知模擬感測器：${name}`);
    this.sensors[name] = value;
    this._emit();
  }

  getState() {
    return {
      leds: this.leds.map(rgb => [...rgb]),
      matrixRows: Uint8Array.from(this.matrixRows),
      oledPages: this.oledPages.map(p => Uint8Array.from(p)),
      servoAngle: this.servoAngle,
      motorSpeed: this.motorSpeed,
      buzzerFreq: this.buzzerFreq,
      sensors: {...this.sensors},
    };
  }

  getOledPixels() {
    // Returns 32 rows of 128 booleans
    const grid = [];
    for (let y = 0; y < 32; y++) {
      const page = y >> 3;
      const bit = 1 << (y & 7);
      const row = new Uint8Array(128);
      for (let x = 0; x < 128; x++) {
        row[x] = (this.oledPages[page][x] & bit) ? 1 : 0;
      }
      grid.push(row);
    }
    return grid;
  }

  _ensureOled() {
    if (!this.oledInitialized) {
      for (let p = 0; p < 4; p++) this.oledPages[p].fill(0);
      this.oledInitialized = true;
    }
  }

  execute(rawCommand) {
    const line = String(rawCommand ?? '').replace(/[\r\n]+/g, '');
    if (line.length < 3 || (line[0] !== 'G' && line[0] !== 'S') || line[1] !== ' ') {
      return 'ERR';
    }
    const rest = line.slice(2).trimStart();
    const idMatch = rest.match(/^(\d+)(?:\s+(.*))?$/);
    if (!idMatch) return 'ERR';
    const id = Number(idMatch[1]);
    const tail = idMatch[2] ?? '';

    if (line[0] === 'G') return this._handleGet(id, tail);
    return this._handleSet(id, tail);
  }

  _handleGet(id, tail) {
    const parts = tail.trim().split(/\s+/).filter(Boolean);
    switch (id) {
      case 1:
        return `10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70:${this.eeprom[920]}`;
      case 10:
        return 'YZES-5016B:1.0.0';
      case 12: {
        const pin = Number(parts[0] || 0);
        if (pin === 7) {
          const pressed = this.sensors.joystickPressed;
          return String(Number(Number(parts[1]) ? !pressed : pressed));
        }
        return String(this.digitalPins.get(pin) ?? 0);
      }
      case 14: {
        const pin = Number(parts[0] || 0);
        if (pin === 14) return String(Math.round(this.sensors.x));
        if (pin === 15) return String(Math.round(this.sensors.y));
        if (pin === 20) return String(Math.round(this.sensors.hall));
        return '512';
      }
      case 25: {
        const kind = parts[1] || 'T';
        const val = kind === 'H' ? this.sensors.humidity : this.sensors.temperature;
        return Number(val).toFixed(2);
      }
      case 26:
        return String(Math.max(0, Math.round(this.sensors.light)));
      case 33: {
        const addr = Number(parts[0] || 0);
        return String(addr >= 0 && addr < this.eeprom.length ? this.eeprom[addr] : 0);
      }
      case 48:
        return '00000000000000000000' + String(this.eeprom[920]);
      case 70: {
        const info = this._inspectStandaloneEeprom();
        return `${info.valid ? 1 : 0},${this.standaloneRunning ? 1 : 0},${info.valid ? info.length : 0}`;
      }
      case 91: {
        if (this.sensors.noEcho || this.sensors.distance <= 0) return '0.00';
        return Number(this.sensors.distance).toFixed(2);
      }
      case 92: {
        if (this.sensors.noEcho || this.sensors.distance <= 0) return '0';
        return String(Math.round(this.sensors.distance * 57));
      }
      default:
        return 'ERR';
    }
  }

  _handleSet(id, tail) {
    const parts = tail.trim().split(/\s+/).filter(Boolean);
    switch (id) {
      case 11: {
        const pin = Number(parts[0] || 0);
        const val = Number(parts[1] || 0) ? 1 : 0;
        this.digitalPins.set(pin, val);
        this._emit();
        return 'OK';
      }
      case 13: {
        const pin = Number(parts[0] || 0);
        const val = Math.max(0, Math.min(255, Number(parts[1] || 0)));
        this.pwmPins.set(pin, val);
        this._emit();
        return 'OK';
      }
      case 16:
        return 'OK';
      case 21: {
        const deg = Math.max(0, Math.min(180, Number(parts[1] || 0)));
        this.servoAngle = deg;
        this._emit();
        return 'OK';
      }
      case 31: {
        const freq = Number(parts[1] || 0);
        this.buzzerFreq = freq > 0 ? freq : 0;
        this._emit();
        return 'OK';
      }
      case 32: {
        const addr = Number(parts[0] || 0);
        const val = Number(parts[1] || 0) & 0xff;
        if (addr >= 0 && addr < this.eeprom.length) this.eeprom[addr] = val;
        return 'OK';
      }
      case 44: {
        // S 44 din cs clk dev count hex(16)
        const hex = parts[5] || '';
        for (let row = 0; row < 8; row++) {
          const byteStr = hex.slice(row * 2, row * 2 + 2);
          if (byteStr.length < 2) break;
          const val = Number.parseInt(byteStr, 16);
          if (Number.isNaN(val)) break;
          this.matrixRows[row] = val;
        }
        this._emit();
        return 'OK';
      }
      case 45: {
        // S 45 pin index total r g b
        const idx = Number(parts[1] || 0);
        const r = Math.max(0, Math.min(255, Number(parts[3] || 0)));
        const g = Math.max(0, Math.min(255, Number(parts[4] || 0)));
        const b = Math.max(0, Math.min(255, Number(parts[5] || 0)));
        if (idx === -1) {
          for (let i = 0; i < 8; i++) this.leds[i] = [r, g, b];
        } else if (idx >= 0 && idx < 8) {
          this.leds[idx] = [r, g, b];
        }
        this._emit();
        return 'OK';
      }
      case 47: {
        const freq = Number(parts[1] || 0);
        this.buzzerFreq = freq > 0 ? freq : 0;
        this._emit();
        return 'OK';
      }
      case 50: {
        this.buzzerFreq = 0;
        this._emit();
        return 'OK';
      }
      case 54: {
        // S 54 row col addr text... (preserve spaces in text!)
        const m = tail.match(/^\s*(\d+)\s+(\d+)\s+(0x[0-9a-fA-F]+|\d+)\s?(.*)$/);
        if (!m) return 'OK';
        const row = Number(m[1]);
        const col = Number(m[2]);
        const text = m[4] ?? '';
        this._ensureOled();
        if (row >= 1 && row <= 4 && col >= 1 && col <= 21) {
          const page = this.oledPages[row - 1];
          let x = (col - 1) * 6;
          for (let i = 0; i < text.length && x < 128; i++) {
            const code = text.charCodeAt(i);
            const glyphIndex = code >= 0x20 && code <= 0x7e ? code - 0x20 : 0;
            for (let gx = 0; gx < 5 && x < 128; gx++, x++) {
              page[x] = FONT_5X7[glyphIndex * 5 + gx];
            }
            if (x < 128) page[x++] = 0;
          }
          // SSD1306Ascii clearToEOL()
          while (x < 128) page[x++] = 0;
        }
        this._emit();
        return 'OK';
      }
      case 55: {
        this._ensureOled();
        for (let p = 0; p < 4; p++) this.oledPages[p].fill(0);
        this._emit();
        return 'OK';
      }
      case 60: {
        // S 60 x page addr hex...
        const xStart = Number(parts[0]);
        const pageIdx = Number(parts[1]);
        const hex = parts[3] || '';
        if (Number.isNaN(xStart) || Number.isNaN(pageIdx) || xStart < 0 || xStart > 127 || pageIdx < 0 || pageIdx > 3) {
          return 'ERR';
        }
        this._ensureOled();
        const page = this.oledPages[pageIdx];
        for (let x = xStart, cursor = 0; x < 128 && cursor + 1 < hex.length; x++, cursor += 2) {
          const val = Number.parseInt(hex.slice(cursor, cursor + 2), 16);
          if (Number.isNaN(val)) break;
          page[x] = val;
        }
        this._emit();
        return 'OK';
      }
      case 70: {
        // S 70 offset hex...
        const off = Number(parts[0]);
        const hex = parts[1] || '';
        if (!Number.isInteger(off) || off < 0 || off >= 900 || !hex || hex.length % 2 !== 0) return 'ERR';
        const count = hex.length / 2;
        if (off + count > 900) return 'ERR';
        this.standaloneRunning = false;
        for (let i = 0; i < count; i++) {
          const val = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
          if (Number.isNaN(val)) return 'ERR';
          this.eeprom[off + i] = val;
        }
        return 'OK';
      }
      case 71: {
        const mode = Number(parts[0]);
        if (mode === 0) {
          this.standaloneRunning = false;
          this.motorSpeed = 0;
          this.buzzerFreq = 0;
          this._emit();
          return 'OK';
        }
        if (mode === 1) {
          const info = this._inspectStandaloneEeprom();
          if (!info.valid) return 'ERR';
          this.standaloneRunning = true;
          this._emit();
          return 'OK';
        }
        if (mode === 2) {
          this.standaloneRunning = false;
          this.eeprom[0] = 0xff;
          this.eeprom[1] = 0xff;
          this.motorSpeed = 0;
          this.buzzerFreq = 0;
          this._emit();
          return 'OK';
        }
        return 'ERR';
      }
      case 90: {
        const speed = Math.max(-255, Math.min(255, Number(parts[2] || 0)));
        this.motorSpeed = speed;
        this._emit();
        return 'OK';
      }
      default:
        return 'ERR';
    }
  }
}
