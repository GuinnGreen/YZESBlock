import test from "node:test";
import assert from "node:assert/strict";
import { Board, QUNO_OUTPUT_PINS } from "../src/board.js";
import { extensions, filterBoardCategories, projectBoardNotice } from "../src/extensions.js";

function setup(boardType) {
  const sent = [], notices = [];
  const board = new Board(async (p, q) =>
    p === "IsConnectedWithMode" ? "1" : (sent.push(q.Data), q.Data.startsWith("G ") ? "1" : "OK"));
  board.firmwareBlocked = false;
  board.boardType = boardType;
  const app = { board, ai: {}, hardwareThreads: new Set(), notify: (m) => notices.push(m),
    vm: { runtime: { _stopThread() {} } } };
  const exts = extensions(app);
  const quno = exts.find((e) => e.getInfo().id === "quno");
  const hardware = exts.find((e) => e.getInfo().id === "classroom5016");
  return { sent, notices, quno, hardware, board };
}

test("Quno category exposes on-board parts, servo and safe pin menus", () => {
  const { quno } = setup("quno");
  const info = quno.getInfo();
  assert.equal(info.name, "Quno");
  const opcodes = info.blocks.map((b) => b.opcode);
  assert.deepEqual(opcodes, ["button", "rgb", "rgbOff", "beep", "tone", "silence", "distance", "servo",
    "pinWrite", "pinRead", "analogRead", "pwmWrite"]);
  const pinMenu = info.menus[info.blocks.find((b) => b.opcode === "pinWrite").arguments.PIN.menu];
  assert.equal(pinMenu.acceptReporters, false);
  assert.deepEqual(pinMenu.items.map((i) => Number(i.value)), QUNO_OUTPUT_PINS);
  assert.deepEqual(pinMenu.items.slice(-4).map((i) => i.text), ["A2", "A3", "A4", "A5"]);
  for (const forbidden of [0, 1, 2, 3, 4, 9, 10, 11, 14, 15])
    assert.ok(!pinMenu.items.some((i) => Number(i.value) === forbidden));
  for (const menu of Object.values(info.menus)) assert.equal(menu.acceptReporters, false);
  const servo = info.blocks.find((b) => b.opcode === "servo");
  assert.equal(servo.arguments.PIN.defaultValue, "6");
});

test("Quno blocks drive the board when a Quno is connected", async () => {
  const { quno, sent } = setup("quno");
  await quno.rgb({ R: 255, G: 0, B: 0 }, {});
  assert.equal(await quno.button({ SIDE: "left" }, {}), true);
  assert.deepEqual(sent, ["S 13 10 255", "S 13 9 0", "S 13 11 0", "G 12 2 1"]);
});

test("Quno blocks refuse to run on a 5016B and 5016B blocks refuse on a Quno", async () => {
  {
    const { quno, sent, notices } = setup("5016B");
    await quno.rgb({ R: 255, G: 0, B: 0 }, {});
    assert.deepEqual(sent, []);
    assert.match(notices.join(), /這是 Quno 的積木，目前連的是 5016B/);
  }
  {
    const { hardware, sent, notices } = setup("quno");
    await hardware.servo({ ANGLE: 90 }, {});
    await hardware.motor({ DIRECTION: "正轉", SPEED: 50 }, {});
    assert.deepEqual(sent, []);
    assert.match(notices.join(), /這是 5016B 的積木，目前連的是 Quno/);
  }
});

test("toolbox shows only the connected board's category", () => {
  const items = [{ id: "classroom5016", xml: "a" }, { id: "quno", xml: "b" }, { id: "classroomAI", xml: "c" }];
  assert.deepEqual(filterBoardCategories(items, "quno").map((i) => i.id), ["quno", "classroomAI"]);
  assert.deepEqual(filterBoardCategories(items, "5016B").map((i) => i.id), ["classroom5016", "classroomAI"]);
});

test("a ticked monitor of the other board's block stays quiet instead of repeating an error", async () => {
  const { hardware, notices, sent } = setup("quno");
  const util = { thread: { updateMonitor: true } };
  const value = await hardware.distance({}, util);
  assert.equal(value, "");
  assert.deepEqual(notices, []);
  assert.deepEqual(sent, []);
});

test("with no board connected, the other board's block asks to connect that board", async () => {
  const { hardware, board, notices, sent } = setup("quno");
  board.firmwareBlocked = true;
  await hardware.servo({ ANGLE: 90 }, {});
  assert.deepEqual(sent, []);
  assert.match(notices.join(), /這是 5016B 的積木，請接上 5016B 再執行/);
  assert.doesNotMatch(notices.join(), /目前連的是/);
});

test("opening a project made for the other board explains it once", () => {
  const five = [{ blocks: { _blocks: { a: { opcode: "event_whenflagclicked" }, b: { opcode: "classroom5016_servo" } } } }];
  const quno = [{ blocks: { _blocks: { a: { opcode: "quno_rgb" }, m: { opcode: "quno_menu_buttons" } } } }];
  assert.equal(projectBoardNotice(five, "quno"), "這個作品用的是 5016B 的積木，目前是 Quno 積木；請接上 5016B 再執行");
  assert.equal(projectBoardNotice(quno, "5016B"), "這個作品用的是 Quno 的積木，目前是 5016B 積木；請接上 Quno 再執行");
  assert.equal(projectBoardNotice(five, "5016B"), "");
  assert.equal(projectBoardNotice([{ blocks: { _blocks: { a: { opcode: "motion_movesteps" } } } }], "quno"), "");
});
