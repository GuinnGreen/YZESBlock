// Runs a Nano firmware image in avr8js with just enough of the 5016B around it to observe
// what a command does: UART replies, WS2812 bytes, MAX7219 words, PWM/servo/tone timing,
// an SSD1306 frame buffer, a BH1750, a DHT11 and an ultrasonic echo.
import fs from 'node:fs';
import {CPU, avrInstruction, AVRTimer, timer0Config, timer1Config, timer2Config, AVRUSART, usart0Config,
  AVRIOPort, portBConfig, portCConfig, portDConfig, AVRTWI, twiConfig, AVRADC, adcConfig, AVREEPROM,
  EEPROMMemoryBackend, eepromConfig} from 'avr8js';
function load(hexPath) {
  const prog = new Uint8Array(0x8000);
  for (const line of fs.readFileSync(hexPath, 'utf8').split('\n')) {
    if (line[0] !== ':') continue;
    const n = parseInt(line.substr(1, 2), 16), addr = parseInt(line.substr(3, 4), 16);
    if (parseInt(line.substr(7, 2), 16) === 0) for (let i = 0; i < n; i++) prog[addr + i] = parseInt(line.substr(9 + i * 2, 2), 16);
  }
  return new Uint16Array(prog.buffer);
}
const us = cycles => cycles / 16;
export class Board {
  constructor(hex, {boardType = 5} = {}) {
    const cpu = this.cpu = new CPU(load(hex), 0x900), F = 16e6;
    new AVRTimer(cpu, timer0Config); new AVRTimer(cpu, timer1Config); new AVRTimer(cpu, timer2Config);
    this.B = new AVRIOPort(cpu, portBConfig); this.C = new AVRIOPort(cpu, portCConfig); this.D = new AVRIOPort(cpu, portDConfig);
    this.usart = new AVRUSART(cpu, usart0Config, F); this.out = '';
    this.usart.onByteTransmit = b => { this.out += String.fromCharCode(b); };
    this.adc = new AVRADC(cpu, adcConfig);
    const ee = new EEPROMMemoryBackend(1024); ee.memory[920] = boardType; new AVREEPROM(cpu, ee, eepromConfig);
    this.rx = []; this.edges = [];
    for (const [name, port] of [['B', this.B], ['C', this.C], ['D', this.D]]) {
      let prev = Array.from({length: 8}, (_, i) => port.pinState(i));
      port.addListener(() => { for (let i = 0; i < 8; i++) { const st = port.pinState(i); if (st !== prev[i]) { this.edges.push([name + i, st, cpu.cycles]); prev[i] = st; } } });
    }
    // I2C: SSD1306 at 0x3C (128x32 frame buffer, page addressing), BH1750 at 0x23.
    this.oled = Array.from({length: 4}, () => new Uint8Array(128)); this.lux = [0x01, 0x40];
    const twi = new AVRTWI(cpu, twiConfig, F); let addr = 0, write = true, first = true, control = 0, page = 0, col = 0, reads = 0;
    twi.eventHandler = {
      start: () => twi.completeStart(), stop: () => twi.completeStop(),
      connectToSlave: (a, w) => { addr = a; write = w; first = true; reads = 0; twi.completeConnect(a === 0x3c || a === 0x23); },
      writeByte: v => {
        if (addr === 0x3c) {
          if (first) { control = v; first = false; }
          else if (control === 0x40) { if (col < 128) this.oled[page][col++] = v; }
          else if (v >= 0xb0 && v <= 0xb7) page = v & 3;
          else if (v <= 0x0f) col = (col & 0xf0) | v;
          else if (v >= 0x10 && v <= 0x1f) col = (col & 0x0f) | ((v & 0x0f) << 4);
        }
        twi.completeWrite(true);
      },
      readByte: () => twi.completeRead(addr === 0x23 ? this.lux[reads++ % 2] : 0xff),
    };
    // Ultrasonic: echo (A3) goes high for echoUs after the trigger (A2) falls.
    this.echoUs = 0; let trig = false;
    this.C.addListener(() => {
      const st = this.C.pinState(2);
      if (st === 1) trig = true;
      else if (st === 0 && trig) { trig = false; if (this.echoUs) cpu.addClockEvent(() => { this.C.setPin(3, true); cpu.addClockEvent(() => this.C.setPin(3, false), this.echoUs * 16); }, 400 * 16); }
    });
    // DHT11 on D5: [humidity, humidity/10, temperature, temperature/10].
    this.dht = null; let lowAt = 0, busy = false;
    this.D.addListener(() => {
      const st = this.D.pinState(5);
      if (busy || !this.dht) return;
      if (st === 0) lowAt = cpu.cycles;
      else if (st >= 2 && lowAt && us(cpu.cycles - lowAt) > 10000) {
        lowAt = 0; busy = true;
        const bytes = [...this.dht]; bytes.push(bytes.reduce((a, b) => a + b, 0) & 255);
        let t = 30 * 16; const at = (v, d) => { cpu.addClockEvent(() => this.D.setPin(5, v), t); t += d * 16; };
        at(false, 80); at(true, 80);
        for (const b of bytes) for (let i = 7; i >= 0; i--) { at(false, 50); at(true, (b >> i) & 1 ? 70 : 26); }
        at(false, 50); at(true, 10); cpu.addClockEvent(() => { busy = false; }, t + 16);
      }
    });
    this.run(2500);
  }
  run(ms) {
    const end = this.cpu.cycles + ms * 16000;
    while (this.cpu.cycles < end) {
      if (this.rx.length && this.cpu.cycles >= this.nextRx) { this.usart.writeByte(this.rx.shift()); this.nextRx = this.cpu.cycles + 1667; }
      avrInstruction(this.cpu); this.cpu.tick();
    }
  }
  // Send one command; returns the reply. Edges recorded during it are in this.edges.
  cmd(text, ms = 600) {
    this.out = ''; this.edges = [];
    for (const c of text + '\r\n') this.rx.push(c.charCodeAt(0));
    this.nextRx = this.cpu.cycles; this.run(ms);
    return this.out;
  }
  pulses(pin, level = 1) { // widths in µs of every `level` pulse seen during the last command
    const e = this.edges.filter(x => x[0] === pin), out = [];
    for (let i = 0; i + 1 < e.length; i++) if (e[i][1] === level) out.push(Math.round(us(e[i + 1][2] - e[i][2])));
    return out;
  }
  last(pin) { const [name, i] = [pin[0], +pin[1]]; return this[name].pinState(i); }
  ws2812() {
    const e = this.edges.filter(x => x[0] === 'D4'), bits = [], bytes = [];
    for (let i = 0; i + 1 < e.length; i++) if (e[i][1] === 1) bits.push(us(e[i + 1][2] - e[i][2]) > 0.6 ? 1 : 0);
    for (let i = 0; i + 7 < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    return bytes;
  }
  max7219(start) { // 16-bit words clocked into DIN=D12 (B4) on CLK=D11 (B3), latched by CS=D10 (B2)
    let din = start, bits = [], words = [];
    for (const e of this.edges) {
      if (e[0] === 'B4') din = e[1] === 1 ? 1 : 0;
      if (e[0] === 'B3' && e[1] === 1) bits.push(din);
      if (e[0] === 'B2' && e[1] === 1 && bits.length) { words.push(parseInt(bits.join(''), 2).toString(16).padStart(4, '0')); bits = []; }
    }
    return words;
  }
  screen() { return this.oled.map(p => Buffer.from(p).toString('hex')).join('\n'); }
}
