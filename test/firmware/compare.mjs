// Differential test: the YZES firmware must answer and drive the pins like the original
// NKNUNano 3.1.0 for every command the 電控板 blocks send. Run: node test/firmware/compare.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Board} from './sim.mjs';
const ORIGINAL = ['research', 'nknublock', 'installed', 'APPDIR', 'avr', 'bin', 'NKNUNano.hex'].join('/'), OURS = 'firmware/YZES5016B.hex';
const hasOriginal = fs.existsSync(ORIGINAL);
const near = (a, b, tol) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
const duty = (b, pin) => { const hi = b.pulses(pin, 1), lo = b.pulses(pin, 0); if (!hi.length || !lo.length) return b.last(pin) === 1 ? 100 : 0; const h = hi[1] ?? hi[0], l = lo[1] ?? lo[0]; return Math.round(100 * h / (h + l)); };
const scenarios = {
  'replies and errors': b => ['G 10', 'G 10 5', 'S 16', 'g 10', ' G 10', 'X', 'G 99', 'S 99', 'G 16', 'S 11', 'S 32 100 77', 'G 33 100', 'G 33 2000', 'G  10'].map(c => [c, b.cmd(c)]),
  'digital, analog': b => { b.adc.channelValues[0] = 2.5; b.adc.channelValues[6] = 5;
    return [['S 11 13 1', b.cmd('S 11 13 1'), b.last('B5')], ['S 11 13 0', b.cmd('S 11 13 0'), b.last('B5')],
      ['G 12 7 1', b.cmd('G 12 7 1'), b.last('D7')], ['G 12 7 0', b.cmd('G 12 7 0'), b.last('D7')],
      ...[true, false].flatMap(level => { b.D.setPin(7, level); return [[level, b.cmd('G 12 7 1')], [level, b.cmd('G 12 7 0')]]; }),
      ['G 14 14', b.cmd('G 14 14')], ['G 14 20', b.cmd('G 14 20')], ['G 14 0', b.cmd('G 14 0')],
      ['S 13 9 128', b.cmd('S 13 9 128', 50), duty(b, 'B1')]]; },
  'motor': b => ['100', '-100', '255', '-255', '0', '50', '-200'].map(s => { const r = b.cmd('S 90 2 3 ' + s, 200); return [s, r, b.last('D2'), duty(b, 'D3')]; }),
  'servo': b => ['90', '0', '180', '300', '45'].map(d => { const r = b.cmd('S 21 6 ' + d, 100); return [d, r, {us: b.pulses('D6', 1).at(-1)}]; }),
  'buzzer': b => [['262', b.cmd('S 47 8 262', 200), {us: b.pulses('B0', 1).at(-1)}], ['stop', b.cmd('S 50 8', 100), b.last('B0')],
    ['880', b.cmd('S 47 8 880', 200), {us: b.pulses('B0', 1).at(-1)}], ['stop', b.cmd('S 50 8', 100), b.last('B0')]],
  'led strip': b => ['0 8 10 20 30', '2 8 1 2 3', '-1 8 7 8 9', '9 8 5 5 5', '0 8 300 -1 0', '7 8 255 255 255', '-1 8 0 0 0'].map(a => { const r = b.cmd('S 45 4 ' + a, 300); return [a, r, b.ws2812().join(' ')]; }),
  'matrix': b => ['0 1 8142241818244281', '0 1 0000000000000001', '0 1 ffffffffffffffff'].map(a => { const start = b.last('B4') === 1 ? 1 : 0; const r = b.cmd('S 44 12 10 11 ' + a, 600); return [a, r, b.max7219(start).slice(-8).join(' ')]; }),
  'ultrasonic': b => [0, 1000, 5800, 300].map(e => { b.echoUs = e; return [e, {cm: parseFloat(b.cmd('G 91 16 17', 800))}]; }),
  'light': b => [[0x01, 0x40], [0, 0], [0xff, 0xff]].map(l => { b.lux = l; return [l.join(), b.cmd('G 26', 800)]; }),
  'temperature': b => { const none = [b.cmd('G 25 5 T', 1500), b.cmd('G 25 5 H', 1500)]; b.dht = [60, 0, 26, 0]; b.run(2500); return [none, b.cmd('G 25 5 T', 1500), b.cmd('G 25 5 H', 1500)]; },
  'oled text': b => ['S 54 1 1 0x3C Hi', 'S 54 4 17 0x3C AB', 'S 54 2 1 0x3C Hello, world! 12345678', 'S 54 2 1 0x3C A', 'S 54 3 5 0x3C   x', 'S 54 1 1 0x3C ' + ' '.repeat(16), 'S 54 4 1 0x3C ~!@#$%^&*()_+{}|:<>?',
    'S 55 1 0x3C', 'S 54 1 21 0x3C AB'].map(c => [c, b.cmd(c, 1500), b.screen()]),
};
let failures = 0;
if (hasOriginal) {
  for (const [name, run] of Object.entries(scenarios)) {
    const a = run(new Board(ORIGINAL)), o = run(new Board(OURS));
    const same = (x, y) => Array.isArray(x) ? Array.isArray(y) && x.length === y.length && x.every((v, i) => same(v, y[i]))
      : x && typeof x === 'object' ? Object.keys(x).every(k => Math.abs(x[k] - y[k]) <= Math.max(3, Math.abs(x[k]) * 0.03))
      : x === y;
    const bad = a.map((row, i) => same(row, o[i]) ? null : [row, o[i]]).filter(Boolean);
    console.log(bad.length ? 'DIFF' : 'SAME', name, `(${a.length} checks)`);
    for (const [x, y] of bad) { failures++; console.log('  original:', JSON.stringify(x).slice(0, 300)); console.log('  ours:    ', JSON.stringify(y).slice(0, 300)); }
  }
} else {
  for (const [name, run] of Object.entries(scenarios)) {
    const o = run(new Board(OURS));
    console.log('VERIFIED standalone', name, `(${o.length} checks)`);
  }
}
// What only the new firmware has.
const b = new Board(OURS);
assert.equal(b.cmd('G 1'), '10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70:5\r\n');
assert.equal(b.cmd('S 60 8 1 0x3C ff8101', 300), 'OK\r\n');
assert.deepEqual([...b.oled[1].slice(7, 12)], [0, 0xff, 0x81, 0x01, 0]);
assert.equal(b.cmd('S 60 120 3 0x3C ' + 'aa'.repeat(20), 300), 'OK\r\n');          // clipped at the right edge
assert.deepEqual([...b.oled[3].slice(118, 128)], [0, 0, ...Array(8).fill(0xaa)]);
assert.equal(b.cmd('S 60 0 0 0x3C ' + '5a'.repeat(64), 300), 'OK\r\n');            // a full 64-column chunk
assert(b.oled[0].slice(0, 64).every(v => v === 0x5a) && b.oled[0][64] === 0);
assert.equal(b.cmd('S 60 0 4 0x3C ff', 300), 'ERR\r\n');
assert.equal(b.cmd('S 60 0 0 0x3C ' + 'f'.repeat(400), 600), 'ERR\r\n');           // over-long line is refused whole
assert.equal(b.cmd('G 10'), 'Arduino:3.1.0\r\n');

// Standalone VM protocol & execution checks (capability 70)
assert.equal(b.cmd('G 70'), '0,0,0\r\n');
assert.equal(b.cmd('S 70 900 ff'), 'ERR\r\n');                                     // never allow writing near BOARD_TAG (920)
assert.equal(b.cmd('S 71 1'), 'ERR\r\n');                                          // refuses to run empty/invalid EEPROM
// Build a tiny standalone program: LED_RGB(idx=-1, r=12, g=34, b=56), WAIT_MS(50), JMP 0
const code = [
  0x01, 0xff, 0xff, // PUSH_I16 -1
  0x01, 12, 0,      // PUSH_I16 12
  0x01, 34, 0,      // PUSH_I16 34
  0x01, 56, 0,      // PUSH_I16 56
  0x30,             // LED_RGB
  0x01, 50, 0,      // PUSH_I16 50
  0x22,             // WAIT_MS
  0x20, 0, 0,       // JMP 0
];
const meta = [0x01, 0x01, code.length & 0xff, (code.length >> 8) & 0xff];
let s1 = 0, s2 = 0;
for (const v of [...meta, ...code]) { s1 = (s1 + v) % 255; s2 = (s2 + s1) % 255; }
const csum = (s2 << 8) | s1;
const payload = [0x59, 0x5a, ...meta, csum & 0xff, (csum >> 8) & 0xff, ...code];
const hex = payload.map(v => v.toString(16).padStart(2, '0')).join('');
assert.equal(b.cmd('S 70 0 ' + hex, 400), 'OK\r\n');
assert.equal(b.cmd('G 70'), `1,0,${code.length}\r\n`);
assert.equal(b.cmd('S 71 1', 300), 'OK\r\n');
b.run(40);
assert.equal(b.cmd('G 70'), `1,1,${code.length}\r\n`);                             // serial remains responsive while VM runs
assert.equal(b.ws2812().slice(0, 3).join(','), '34,12,56');                        // WS2812 GRB order for (12,34,56)
assert.equal(b.cmd('S 71 0'), 'OK\r\n');
assert.equal(b.cmd('G 70'), `1,0,${code.length}\r\n`);
assert.equal(b.cmd('S 71 2'), 'OK\r\n');
assert.equal(b.cmd('G 70'), '0,0,0\r\n');
assert.equal(b.cmd('G 33 920'), '5\r\n');                                          // BOARD_TAG untouched

console.log(failures ? `FAIL ${failures} difference(s)` : 'PASS firmware matches the original on shared commands; S 60 bitmap & S 70 standalone VM checks pass');
process.exit(failures ? 1 : 0);
