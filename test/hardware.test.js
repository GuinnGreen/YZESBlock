import test from "node:test";
import assert from "node:assert/strict";
import { Board } from "../src/board.js";
test("disconnected board sends no control command", async () => {
  let sent = [];
  const b = new Board(async (p, q) => {
    sent.push([p, q]);
    return "0";
  });
  await assert.rejects(b.servo(90), /連接/);
  assert.equal(sent.length, 1);
});
test("fixed pin commands, clamping, zero sensor and ERR separation", async () => {
  const commands = [];
  const b = new Board(async (p, q) => {
    if (p === "IsConnectedWithMode") return "1";
    commands.push(q.Data);
    return q.Data.startsWith("G") ? "0" : "OK";
  });
  await b.servo(200);
  await b.motor("反轉", 120);
  assert.deepEqual(commands, ["S 21 6 180", "S 90 2 3 -255"]);
  assert.equal(await b.read("x"), 0);
  b.request = async (p) => (p === "IsConnectedWithMode" ? "1" : "ERR");
  await assert.rejects(b.read("x"));
});
test("stop sends only motor/buzzer stop, never display clear or servo reset", async () => {
  const cmds = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (cmds.push(q.Data), "OK"),
  );
  await b.stop();
  assert.deepEqual(cmds, ["S 90 2 3 0", "S 50 8"]);
});
test("brightness retains original colours through off and back on", async () => {
  let cmds = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (cmds.push(q.Data), "OK"),
  );
  await b.led(1, "#ff0000");
  await b.brightness(0);
  await b.brightness(100);
  assert.equal(cmds.at(-1), "S 45 4 0 8 255 0 0");
});
test("OLED overwrites only the selected row in two padded commands", async () => {
  const cmds = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (cmds.push(q.Data), "OK"),
  );
  await b.oled(9, "Hi");
  assert.deepEqual(cmds, [
    "S 54 4 1 0x3C Hi" + " ".repeat(14),
    "S 54 4 17 0x3C " + " ".repeat(5),
  ]);
  assert.throws(() => b.oled(1, "中文"), /字型/);
});
test("notes wait without blocking sensor transport; stop cancels a waiting note", async () => {
  const commands = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode"
      ? "1"
      : (commands.push(q.Data), q.Data.startsWith("G ") ? "512" : "OK"),
  );
  const note = b.beep("中音 Do", 1);
  const ended = assert.rejects(note, { name: "Cancelled" });
  assert.equal(await b.read("x"), 512);
  assert.deepEqual(commands.slice(0, 2), ["S 47 8 262", "G 14 14"]);
  await b.stop();
  await ended;
});
test("RGB channel inputs clamp independently and retain master brightness", async () => {
  const sent = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (sent.push(q.Data), "OK"),
  );
  await b.brightness(50);
  sent.length = 0;
  await b.ledRGB(300, 127.6, -10);
  // The whole strip in one colour is a single "all LEDs" command.
  assert.deepEqual(sent, ["S 45 4 -1 8 128 64 0"]);
  assert.deepEqual(b.colours[0], [255, 128, 0]);
  sent.length = 0;
  assert.throws(() => b.ledRGB("bad", 0, 0));
  assert.equal(sent.length, 0);
});
test("single RGB updates only chosen LED and clamps index without selecting all", async () => {
  const sent = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (sent.push(q.Data), "OK"),
  );
  await b.ledRGB(10, 20, 30);
  await b.ledOneRGB(3, 255, 128, 0);
  assert.deepEqual(b.colours[2], [255, 128, 0]);
  assert(
    b.colours.filter((_, i) => i !== 2).every((c) => c.join() === "10,20,30"),
  );
  await b.ledOneRGB(0, 0, 0, 0);
  assert.deepEqual(b.colours[0], [0, 0, 0]);
  assert.deepEqual(b.colours[1], [10, 20, 30]);
  await b.ledOneRGB(99, 300, -1, 12.6);
  assert.deepEqual(b.colours[7], [255, 0, 13]);
});
test("consecutive blocks share one connection check; failures and stop re-check", async () => {
  let checks = 0, fail = false;
  const b = new Board(async (p) => p === "IsConnectedWithMode" ? (checks++, "1") : fail ? "ERR" : "OK");
  await b.servo(10); await b.servo(20);
  assert.equal(checks, 1);
  fail = true; await assert.rejects(b.servo(30)); fail = false;
  await b.servo(40);
  assert.equal(checks, 2);
  await b.stop();
  assert.equal(checks, 3);
});
test("block layer: computed LED index 0 stays one LED; stage monitors share reads quietly", async () => {
  const { extensions } = await import("../src/extensions.js");
  const sent = [], notices = [], stopped = [];
  let live = "1";
  const board = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? live : (sent.push(q.Data), q.Data.startsWith("G ") ? "42" : "OK"),
  );
  const app = {
    board, ai: {}, hardwareThreads: new Set(),
    notify: (m) => notices.push(m),
    vm: { runtime: { _stopThread: (t) => stopped.push(t) } },
  };
  const [hardware] = extensions(app);
  await hardware.ledOne({ INDEX: 0, COLOR: "#ff0000" }, {});
  assert.deepEqual(board.colours.map((c) => c.join()), ["255,0,0", ...Array(7).fill("0,0,0")]);
  sent.length = 0;
  const monitor = { thread: { updateMonitor: true } };
  const values = await Promise.all([hardware.light({}, monitor), hardware.light({}, monitor)]);
  assert.deepEqual(values, [42, 42]);
  assert.equal(sent.length, 1);
  live = "0"; board.liveAt = 0;
  assert.equal(await hardware.x({}, monitor), "");
  assert.equal(notices.length, 0);
  assert.equal(stopped.length, 0);
  assert.equal(await hardware.x({}, { thread: {} }), "");
  assert.equal(notices.length, 1);
});
test("LED strip: fill only when the whole strip ends up one colour; tolerant colour input", async () => {
  const sent = [];
  const b = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (sent.push(q.Data), "OK"),
  );
  await b.led(0, "#102030");
  await b.led(3, "#ff0000");
  await b.led(0, "#102030");
  assert.deepEqual(sent, ["S 45 4 -1 8 16 32 48", "S 45 4 2 8 255 0 0", "S 45 4 2 8 16 32 48"]);
  sent.length = 0;
  await b.led(0, "#102030");
  assert.equal(sent.length, 0);
  await b.led(1, 0xff8800);
  await b.led(2, "#0f0");
  assert.deepEqual(sent, ["S 45 4 0 8 255 136 0", "S 45 4 1 8 0 255 0"]);
  assert.throws(() => b.led(1, "red"), /顏色/);
  const { extensions } = await import("../src/extensions.js");
  const [, ai] = extensions({ board: b, ai: {} });
  const hidden = ai.getInfo().blocks.filter((x) => x.hideFromPalette).map((x) => x.opcode);
  assert.deepEqual(hidden, ["loadLink", "loadZIP", "ready"]);
  assert.equal(typeof ai.loadLink, "function");
});
test("OLED Chinese: needs the bitmap firmware, then sends a 16-pixel line as four S 60 strips", async () => {
  const sent = [], notices = [];
  const b = new Board(async (p, q) => p === "IsConnectedWithMode" ? "1" : (sent.push(q.Data), "OK"));
  b.onNotice = (m) => notices.push(m);
  b.renderText = (text) => ({ pages: [new Uint8Array(128).fill(0x0f), new Uint8Array(128).fill(0xa0)], clipped: text.length > 8 });
  assert.throws(() => b.oled(1, "你好"), /更新電控板韌體/);
  b.oledBitmap = true;
  await b.oled(2, "你好");
  assert.deepEqual(sent, [
    "S 60 0 0 0x3C " + "0f".repeat(64), "S 60 64 0 0x3C " + "0f".repeat(64),
    "S 60 0 1 0x3C " + "a0".repeat(64), "S 60 64 1 0x3C " + "a0".repeat(64),
  ]);
  sent.length = 0;
  await b.oled(4, "一二三四五六七八九");
  assert.match(sent[0], /^S 60 0 2 /); assert.match(sent[3], /^S 60 64 3 /);
  assert.match(notices[0], /8 個字/);
  sent.length = 0;
  await b.oled(1, "Hi");
  assert.deepEqual(sent, ["S 54 1 1 0x3C Hi" + " ".repeat(14), "S 54 1 17 0x3C " + " ".repeat(5)]);
});
test("ultrasonic with no echo reports 999 instead of stopping the script", async () => {
  let reply = "0.00";
  const b = new Board(async (p) => (p === "IsConnectedWithMode" ? "1" : reply));
  assert.equal(await b.read("distance"), 999);
  reply = "17.46"; assert.equal(await b.read("distance"), 17.46);
  reply = "ERR"; await assert.rejects(b.read("distance"));
});

test("RGB toolbox offers one target selector and all-off while legacy commands stay registered", async () => {
  const { extensions } = await import("../src/extensions.js");
  const board = new Board(async (path) => path === "IsConnectedWithMode" ? "1" : "OK");
  const [hardware] = extensions({ board });
  const { blocks, menus } = hardware.getInfo();
  const strip = blocks.slice(0, blocks.findIndex(block => block.opcode === "matrix"));
  assert.deepEqual(strip.filter(block => !block.hideFromPalette).map(block => block.opcode), ["setStripRGB", "ledOff"]);
  assert.deepEqual(strip.filter(block => block.hideFromPalette).map(block => block.opcode), ["ledAll", "ledRGB", "ledOne", "ledOneRGB", "brightness"]);
  const rgbBlock = strip.find(block => block.opcode === "setStripRGB");
  assert.match(rgbBlock.text, /紅\(R\) \[R\] 綠\(G\) \[G\] 藍\(B\) \[B\]/);
  assert.deepEqual(["R", "G", "B"].map(channel => rgbBlock.arguments[channel].defaultValue), [0, 0, 0]);
  const targets = menus.stripTargets.items.map(item => item.value);
  assert.deepEqual(targets, ["all", "1", "2", "3", "4", "5", "6", "7", "8"]);
  await hardware.setStripRGB({ TARGET: "all", R: 11, G: 22, B: 33 });
  for (const target of targets.slice(1)) {
    assert.deepEqual(board.colours[Number(target) - 1], [11, 22, 33]);
    await hardware.setStripRGB({ TARGET: target, R: Number(target), G: 45, B: 67 });
  }
  assert.deepEqual(board.colours, targets.slice(1).map(target => [Number(target), 45, 67]));
  await hardware.ledOff();
  assert.deepEqual(board.colours, Array(8).fill([0, 0, 0]));
});

test("older 5×5 patterns retain their rows in the upper left of the 8×8 matrix", async () => {
  const sent = [];
  const board = new Board(async (path, args) =>
    path === "IsConnectedWithMode" ? "1" : (sent.push(args.Data), "OK"));
  await board.matrix("10001" + "00000".repeat(3) + "10001");
  assert.deepEqual(sent, ["S 44 12 10 11 0 1 8800000088000000"]);
});
import { NO_ECHO_CM, QUNO_OUTPUT_PINS, QUNO_PWM_PINS, QUNO_SERVO_PINS, QUNO_ANALOG_PINS } from "../src/board.js";
function qunoBoard(reply = () => "OK") {
  const cmds = [];
  const b = new Board(async (p, q) => {
    if (p === "IsConnectedWithMode") return "1";
    cmds.push(q.Data);
    return reply(q.Data);
  });
  b.boardType = "quno";
  return { b, cmds };
}
const DRIVES_BUTTON_PIN = /^S (11|13|21|31|47|50|90) [24]\b/;
test("Quno RGB maps red/green/blue onto D10/D9/D11 with clamping", async () => {
  const { b, cmds } = qunoBoard();
  await b.qunoRGB(255, 0, 128);
  await b.qunoRGB(300, -5, 12.4);
  assert.deepEqual(cmds, ["S 13 10 255", "S 13 9 0", "S 13 11 128", "S 13 10 255", "S 13 9 0", "S 13 11 12"]);
});
test("Quno buttons are read without pull-up and pressed reads true", async () => {
  const { b, cmds } = qunoBoard((c) => (c === "G 12 2 1" ? "1" : "0"));
  assert.equal(await b.qunoButton("left"), true);
  assert.equal(await b.qunoButton("right"), false);
  assert.deepEqual(cmds, ["G 12 2 1", "G 12 4 1"]);
  await assert.rejects(async () => b.qunoButton("middle"));
});
test("Quno distance treats no echo and the 244 cm glitch as very far", async () => {
  for (const [raw, expected] of [["244.75", NO_ECHO_CM], ["0.00", NO_ECHO_CM], ["57.49", 57.49]]) {
    const { b, cmds } = qunoBoard(() => raw);
    assert.equal(await b.qunoDistance(), expected);
    assert.deepEqual(cmds, ["G 91 14 15"]);
  }
});
test("Quno buzzer plays on D3 and silences with noTone, never S 50", async () => {
  const { b, cmds } = qunoBoard();
  await b.qunoTone("中音 Do");
  await b.qunoSilence();
  await b.qunoBeep("中音 Do", 0);
  assert.deepEqual(cmds, ["S 47 3 262", "S 31 3 0 0", "S 47 3 262", "S 31 3 0 0"]);
});
test("Quno pin blocks reject pins outside the white lists and send nothing", async () => {
  const { b, cmds } = qunoBoard();
  await assert.rejects(async () => b.qunoPinWrite(2, 1));
  await assert.rejects(async () => b.qunoPinWrite(4, 1));
  await assert.rejects(async () => b.qunoPwmWrite(9, 10));
  await assert.rejects(async () => b.qunoServo(4, 90));
  await assert.rejects(async () => b.qunoAnalogRead(2));
  assert.deepEqual(cmds, []);
  await b.qunoPinWrite(13, 1);
  await b.qunoPwmWrite(5, 300);
  await b.qunoServo(6, 200);
  assert.deepEqual(cmds, ["S 11 13 1", "S 13 5 255", "S 21 6 180"]);
  assert.deepEqual(QUNO_PWM_PINS, [5, 6]);
  assert.deepEqual(QUNO_OUTPUT_PINS, [5, 6, 7, 8, 12, 13, 16, 17, 18, 19]);
  assert.deepEqual(QUNO_SERVO_PINS, [5, 6, 7, 8, 12, 13]);
  assert.deepEqual(QUNO_ANALOG_PINS, [14, 15, 16, 17, 18, 19]);
});
test("Quno pin reads use no pull-up and analog reads return the raw value", async () => {
  const { b, cmds } = qunoBoard((c) => (c.startsWith("G 14") ? "512" : "1"));
  assert.equal(await b.qunoPinRead(7), true);
  assert.equal(await b.qunoAnalogRead(16), 512);
  assert.deepEqual(cmds, ["G 12 7 1", "G 14 16"]);
});
test("SAFETY: stopping a Quno never drives the button pins D2/D4", async () => {
  const { b, cmds } = qunoBoard();
  await b.stop();
  assert.ok(cmds.length > 0);
  for (const c of cmds) {
    assert.doesNotMatch(c, DRIVES_BUTTON_PIN);
    assert.doesNotMatch(c, /^S (50|90) /);
  }
  assert.deepEqual(cmds, ["S 31 3 0 0", "S 13 10 0", "S 13 9 0", "S 13 11 0"]);
});
