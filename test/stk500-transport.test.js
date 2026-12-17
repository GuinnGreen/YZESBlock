import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseIntelHex, flashHexImage, sha256Hex } from '../src/transport/stk500.js';
import { WebSerialTransport } from '../src/transport/serial-transport.js';
import { BoardSession } from '../src/transport/board-session.js';
import { Board } from '../src/board.js';

function createMockOptibootTransport({
  validBaud = 57600,
  signature = [0x1e, 0x95, 0x0f],
  corruptReadbackByteAt = -1,
  appResponder = cmd => (cmd === 'G 10' ? 'Arduino:3.1.0' : cmd === 'G 1' ? '10,11,60:5' : 'OK'),
  onFlashed = () => {},
} = {}) {
  const flash = new Uint8Array(32768).fill(0xff);
  let openBaud = 0;
  let isOpen = false;
  let inBootloader = false;
  let wordAddr = 0;
  let rxQueue = [];
  let txLog = [];
  let flashWrites = 0;

  return {
    get isOpen() { return isOpen; },
    get flashWrites() { return flashWrites; },
    get flashMemory() { return flash; },
    get txLog() { return txLog; },
    onDisconnect() { return () => {}; },
    async getGrantedPorts() {
      return [{id: 'USB-1A86:7523', label: 'USB-1A86:7523', raw: {open: async () => {}}}];
    },
    async open(_port, {baudRate}) {
      openBaud = baudRate;
      isOpen = true;
      inBootloader = false;
      rxQueue = [];
    },
    async close() {
      isOpen = false;
      inBootloader = false;
      rxQueue = [];
    },
    async setSignals({dataTerminalReady}) {
      if (dataTerminalReady === false) {
        inBootloader = openBaud === validBaud;
      }
    },
    async drainInput() {
      rxQueue = [];
    },
    async writeBytes(bytes) {
      txLog.push({baud: openBaud, bytes: Uint8Array.from(bytes)});
      if (!inBootloader) return;
      const cmd = bytes[0];
      if (cmd === 0x30 && bytes[1] === 0x20) { // STK_GET_SYNC
        rxQueue.push(0x14, 0x10);
      } else if (cmd === 0x75 && bytes[1] === 0x20) { // STK_READ_SIGN
        rxQueue.push(0x14, ...signature, 0x10);
      } else if (cmd === 0x50 || cmd === 0x51) { // ENTER / LEAVE PROGMODE
        if (cmd === 0x51 && flashWrites) onFlashed();
        rxQueue.push(0x14, 0x10);
      } else if (cmd === 0x55) { // STK_LOAD_ADDRESS (word address LE)
        wordAddr = bytes[1] | (bytes[2] << 8);
        rxQueue.push(0x14, 0x10);
      } else if (cmd === 0x64) { // STK_PROG_PAGE
        const len = (bytes[1] << 8) | bytes[2];
        const byteAddr = wordAddr * 2;
        flash.set(bytes.subarray(4, 4 + len), byteAddr);
        flashWrites++;
        rxQueue.push(0x14, 0x10);
      } else if (cmd === 0x74) { // STK_READ_PAGE
        const len = (bytes[1] << 8) | bytes[2];
        const byteAddr = wordAddr * 2;
        const slice = flash.slice(byteAddr, byteAddr + len);
        if (corruptReadbackByteAt >= byteAddr && corruptReadbackByteAt < byteAddr + len) {
          slice[corruptReadbackByteAt - byteAddr] ^= 0xff;
        }
        rxQueue.push(0x14, ...slice, 0x10);
      }
    },
    async readBytes(length) {
      if (rxQueue.length < length) throw Error('控制板回應逾時');
      const out = Uint8Array.from(rxQueue.splice(0, length));
      return out;
    },
    async sendLine(cmd) {
      return appResponder(cmd);
    },
  };
}

test('parseIntelHex parses shipped YZES5016B.hex and rejects corrupt or oversized images', () => {
  const hex = fs.readFileSync('firmware/YZES5016B.hex', 'utf8');
  const parsed = parseIntelHex(hex);
  assert(parsed.pages.length > 50, 'expected dozens of 128-byte pages');
  assert(parsed.totalBytes > 8000 && parsed.totalBytes < 30720);
  assert.equal(parsed.pages[0].byteAddress, 0);
  assert.equal(parsed.pages[0].wordAddress, 0);
  assert.equal(parsed.pages[1].wordAddress, parsed.pages[1].byteAddress >> 1);

  assert.throws(() => parseIntelHex(':020000001234FF\n:00000001FF'), /總和檢查碼錯誤/);
  assert.throws(() => parseIntelHex(':020000000000FE'), /缺少結尾紀錄/);
  assert.throws(() => parseIntelHex(':02780000112253\n:00000001FF'), /超出 Nano 可用空間/);
});

test('STK500v1 falls back from 115200 to 57600, writes word-addressed pages, and verifies readback', async () => {
  const hex = fs.readFileSync('firmware/YZES5016B.hex', 'utf8');
  const expectedHash = await sha256Hex(hex);
  const parsed = parseIntelHex(hex);
  const mock = createMockOptibootTransport({validBaud: 57600});
  const stages = [];

  const result = await flashHexImage(mock, {id: 'USB-1'}, hex, {
    expectedSha256: expectedHash,
    onProgress: p => stages.push(p.stage),
    sleep: async () => {},
  });

  assert.equal(result.baudRate, 57600);
  assert.equal(result.pagesWritten, parsed.pages.length);
  assert(stages.includes('probe') && stages.includes('flash') && stages.includes('verify-flash'));

  for (const page of parsed.pages) {
    assert.deepEqual(mock.flashMemory.slice(page.byteAddress, page.byteAddress + 128), page.data);
  }
});

test('STK500v1 never writes flash when chip signature is not ATmega328P or hash mismatches', async () => {
  const hex = fs.readFileSync('firmware/YZES5016B.hex', 'utf8');
  const wrongChip = createMockOptibootTransport({validBaud: 115200, signature: [0x1e, 0x98, 0x01]});

  await assert.rejects(
    flashHexImage(wrongChip, {id: 'USB-1'}, hex, {sleep: async () => {}}),
    /不是 ATmega328P/,
  );
  assert.equal(wrongChip.flashWrites, 0);

  await assert.rejects(
    flashHexImage(wrongChip, {id: 'USB-1'}, hex, {expectedSha256: '0'.repeat(64), sleep: async () => {}}),
    /雜湊核對不符/,
  );

  const corruptReadback = createMockOptibootTransport({validBaud: 115200, corruptReadbackByteAt: 200});
  await assert.rejects(
    flashHexImage(corruptReadback, {id: 'USB-1'}, hex, {sleep: async () => {}}),
    /讀回校驗失敗/,
  );
});

test('WebSerialTransport streams chunked lines, drains stale boot noise, and notifies on unplug', async () => {
  let controllerRef;
  const written = [];
  const listeners = new Map();
  const fakeRawPort = {
    getInfo: () => ({usbVendorId: 0x1a86, usbProductId: 0x7523}),
    open: async () => {},
    close: async () => { try { controllerRef?.close(); } catch {} },
    readable: new ReadableStream({
      start(c) { controllerRef = c; },
    }),
    writable: new WritableStream({
      write(chunk) { written.push(new TextDecoder().decode(chunk)); },
    }),
  };
  const fakeNavigatorSerial = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    getPorts: async () => [fakeRawPort],
    requestPort: async () => fakeRawPort,
  };

  const transport = new WebSerialTransport(fakeNavigatorSerial);
  const ports = await transport.getGrantedPorts();
  assert.equal(ports[0].id, 'USB-1A86:7523');
  await transport.open(ports[0], {baudRate: 115200});

  // Push boot noise before sending command
  controllerRef.enqueue(new TextEncoder().encode('boot garbage\r\n'));
  await new Promise(r => setTimeout(r, 15));

  const replyPromise = transport.sendLine('G 10');
  await new Promise(r => setTimeout(r, 10));
  controllerRef.enqueue(new TextEncoder().encode('YZES-5016B:'));
  controllerRef.enqueue(new TextEncoder().encode('1.0.0\r\n'));
  assert.equal(await replyPromise, 'YZES-5016B:1.0.0');
  assert.deepEqual(written, ['G 10\r\n']);

  let unplugged = false;
  transport.onDisconnect(() => { unplugged = true; });
  listeners.get('disconnect')({target: fakeRawPort});
  await new Promise(r => setTimeout(r, 15));
  assert.equal(unplugged, true);
  assert.equal(transport.isOpen, false);
});

test('BoardSession bridges Board directly to SerialTransport and handles blank-board EEPROM setup', async () => {
  const hex = fs.readFileSync('firmware/YZES5016B.hex', 'utf8');
  const hash = await sha256Hex(hex);
  let eeprom920 = 255;
  const mockSerial = createMockOptibootTransport({
    validBaud: 115200,
    appResponder: cmd => {
      if (cmd === 'G 10') return 'YZES-5016B:1.0.0';
      if (cmd === 'G 1') return `10,11,13,14,16,21,25,26,31,32,44,45,48,54,60:${eeprom920}`;
      if (cmd === 'S 32 920 5') { eeprom920 = 5; return 'OK'; }
      if (cmd === 'G 33 920') return String(eeprom920);
      return 'OK';
    },
  });

  const session = new BoardSession({
    serialTransport: mockSerial,
    firmwareHex: hex,
    firmwareSha256: hash,
    bootDelayMs: 0,
    sleep: async () => {},
  });

  const ports = await session.listAuthorizedPorts();
  const flashRes = await session.flashFirmware({portId: ports[0].id, initialize: true});
  assert.equal(flashRes.info.board5016B, true);
  assert.equal(flashRes.info.oledBitmap, true);

  const board = new Board(session.request);
  board.firmwareBlocked = false;
  await board.servo(90);
  assert.equal(await session.request('IsConnectedWithMode'), '1');
});

async function qunoSession(initialTag, {retag = null} = {}) {
  const hex = fs.readFileSync('firmware/YZES5016B.hex', 'utf8');
  const hash = await sha256Hex(hex);
  const state = {eeprom920: initialTag, sent: []};
  const mockSerial = createMockOptibootTransport({
    validBaud: 115200,
    appResponder: cmd => {
      state.sent.push(cmd);
      if (cmd === 'G 10') return 'Arduino:3.1.0';
      if (cmd === 'G 1') return `10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70:${state.eeprom920}`;
      const w = cmd.match(/^S 32 920 (\d+)$/);
      if (w) { state.eeprom920 = Number(w[1]); return 'OK'; }
      if (cmd === 'G 33 920') return String(state.eeprom920);
      return 'OK';
    },
    onFlashed: () => { if (retag !== null) state.eeprom920 = retag; },
  });
  const session = new BoardSession({serialTransport: mockSerial, firmwareHex: hex, firmwareSha256: hash, bootDelayMs: 0, sleep: async () => {}});
  const ports = await session.listAuthorizedPorts();
  return {session, state, portId: ports[0].id};
}

test('first setup as Quno writes board tag 6 and reports a Quno', async () => {
  const {session, state, portId} = await qunoSession(255);
  const res = await session.flashFirmware({portId, initialize: true, boardType: 'quno'});
  assert.ok(state.sent.includes('S 32 920 6'));
  assert.ok(!state.sent.includes('S 32 920 5'));
  assert.equal(res.info.board, 'quno');
});

test('firmware update on a Quno keeps tag 6 and never writes the 5016B tag', async () => {
  const {session, state, portId} = await qunoSession(6);
  const res = await session.flashFirmware({portId});
  assert.equal(res.info.board, 'quno');
  assert.ok(!state.sent.some(c => c.startsWith('S 32 920')));
});

test('firmware update fails when the board tag changes across the flash', async () => {
  const {session, portId} = await qunoSession(6, {retag: 5});
  await assert.rejects(session.flashFirmware({portId}), /燒錄後板型與燒錄前不同/);
});
