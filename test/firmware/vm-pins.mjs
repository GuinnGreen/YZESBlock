// Pin-addressed standalone VM ops (capability 72) and board-aware stop for Quno (EEPROM 920 = 6).
// Run: node test/firmware/vm-pins.mjs
import assert from 'node:assert/strict';
import {Board} from './sim.mjs';
const HEX = 'firmware/YZES5016B.hex';
const DDRD = 0x2a;
const i16 = v => [0x01, v & 0xff, (v >> 8) & 0xff];
function load(b, code) {
  const meta = [0x01, 0x01, code.length & 0xff, (code.length >> 8) & 0xff];
  let s1 = 0, s2 = 0;
  for (const v of [...meta, ...code]) { s1 = (s1 + v) % 255; s2 = (s2 + s1) % 255; }
  const payload = [0x59, 0x5a, ...meta, s1, s2, ...code];
  assert.equal(b.cmd('S 70 0 ' + payload.map(v => v.toString(16).padStart(2, '0')).join(''), 400), 'OK\r\n');
  assert.equal(b.cmd('S 71 1', 300), 'OK\r\n');
}
const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('capability 72 is advertised', () => {
  const b = new Board(HEX, {boardType: 6});
  assert.match(b.cmd('G 1'), /(^|,)72(,|:)/);
});
check('PIN_WRITE drives the given pin', () => {
  const b = new Board(HEX, {boardType: 6});
  load(b, [...i16(1), 0x50, 13, 0x23]);
  b.run(20);
  assert.equal(b.last('B5'), 1);                                   // D13 = PB5
});
check('PIN_READ 2 0 reads an externally driven D2 without pull-up', () => {
  const b = new Board(HEX, {boardType: 6});
  b.D.setPin(2, true);
  load(b, [0x51, 2, 0, 0x50, 13, 0x23]);                         // D13 mirrors D2
  b.run(20);
  assert.equal(b.last('B5'), 1);
  assert.equal(b.cpu.data[DDRD] & 0b100, 0);                       // D2 stayed an input
});
check('PWM_WRITE clamps and writes duty to the pin', () => {
  const b = new Board(HEX, {boardType: 6});
  load(b, [...i16(300), 0x53, 5, ...i16(200), 0x22, 0x23]);
  b.run(20);
  assert.equal(b.last('D5'), 1);                                   // 300 → 255 = steady high
});
check('BEEP_PIN tones the given pin then silences it', () => {
  const b = new Board(HEX, {boardType: 6});
  load(b, [...i16(1000), ...i16(100), 0x56, 3, ...i16(300), 0x22, 0x23]);
  b.edges = []; b.run(60);
  assert.ok(b.edges.filter(e => e[0] === 'D3').length > 20);       // ~1 kHz on D3
  b.run(120); b.edges = []; b.run(30);
  assert.equal(b.edges.filter(e => e[0] === 'D3').length, 0);
});
check('READ_DIST_PINS measures on the given trig/echo pins', () => {
  const b = new Board(HEX, {boardType: 6});
  b.echoUs = 570;                                                   // sim echoes on A2/A3 = 16/17
  load(b, [0x58, 16, 17, ...i16(5), 0x17, 0x21, 16, 0, ...i16(1), 0x50, 13, 0x23, ...i16(0), 0x50, 13, 0x23]);
  b.run(80);
  assert.equal(b.last('B5'), 1);                                    // 10 cm > 5
});
check('stopping on a Quno never makes D2 or D4 outputs', () => {
  const b = new Board(HEX, {boardType: 6});
  load(b, [...i16(440), 0x54, 3, ...i16(100), 0x22, 0x20, 5, 0]);
  b.run(20);
  assert.equal(b.cmd('S 71 0'), 'OK\r\n');
  assert.equal(b.cpu.data[DDRD] & 0b10100, 0);
  b.edges = []; b.run(30);
  assert.equal(b.edges.filter(e => e[0] === 'D3').length, 0);       // buzzer silenced
});
check('on a Quno, 5016B hardware ops and output ops on D2/D4 stop the program', () => {
  for (const code of [[...i16(50), 0x3b, 0x23], [...i16(1), 0x50, 2, 0x23], [...i16(1), 0x50, 4, 0x23]]) {
    const b = new Board(HEX, {boardType: 6});
    load(b, code);
    b.run(20);
    assert.equal(b.cpu.data[DDRD] & 0b10100, 0);
    assert.match(b.cmd('G 70'), /^1,0,/);                            // stopped, not running
  }
});

let failures = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures++; console.log('FAIL ' + name + ': ' + e.message.split('\n')[0]); }
}
console.log(failures ? `FAIL ${failures} VM pin check(s)` : 'PASS VM pin ops and Quno stop');
process.exit(failures ? 1 : 0);
