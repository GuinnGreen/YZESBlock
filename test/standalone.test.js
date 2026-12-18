import test from "node:test";
import assert from "node:assert/strict";
import {
  compileStandaloneTargets,
  buildStandalonePayload,
  chunkPayloadForSerial,
  OP,
} from "../src/standalone-compiler.js";
import { inspectFirmware } from "../src/firmware.js";
import { SimulatorTransport } from "../src/simulator/simulator-transport.js";
import { BoardSession } from "../src/transport/board-session.js";
import { Board as AvrBoard } from "./firmware/sim.mjs";

function makeFlagTargets(blocks) {
  return [{ name: "角色1", isStage: false, blocks }];
}

test("compiler generates valid bytecode for 5016B control + sensor + actuator blocks", () => {
  const targets = makeFlagTargets({
    hat: { opcode: "event_whenflagclicked", next: "setVar", inputs: {}, fields: {} },
    setVar: {
      opcode: "data_setvariableto",
      next: "forever",
      inputs: { VALUE: [1, [4, "1"]] },
      fields: { VARIABLE: ["count", "v1"] },
    },
    forever: {
      opcode: "control_forever",
      next: null,
      inputs: { SUBSTACK: [2, "ifBlock"] },
      fields: {},
    },
    ifBlock: {
      opcode: "control_if_else",
      next: "waitBlock",
      inputs: {
        CONDITION: [2, "ltBlock"],
        SUBSTACK: [2, "ledRed"],
        SUBSTACK2: [2, "ledGreen"],
      },
      fields: {},
    },
    ltBlock: {
      opcode: "operator_lt",
      inputs: { OPERAND1: [2, "dist"], OPERAND2: [1, [4, "20"]] },
      fields: {},
    },
    dist: { opcode: "classroom5016_distance", inputs: {}, fields: {} },
    ledRed: {
      opcode: "classroom5016_setStripRGB",
      next: "oledText",
      inputs: {
        TARGET: [1, "menuAll"],
        R: [1, [4, "255"]],
        G: [1, [4, "0"]],
        B: [1, [4, "0"]],
      },
      fields: {},
    },
    menuAll: { opcode: "classroom5016_menu_stripTargets", fields: { stripTargets: ["all"] } },
    oledText: {
      opcode: "classroom5016_oled",
      next: null,
      inputs: { ROW: [1, [4, "1"]], TEXT: [1, [10, "NEAR"]] },
      fields: {},
    },
    ledGreen: {
      opcode: "classroom5016_setStripRGB",
      next: "oledDist",
      inputs: {
        TARGET: [1, "menuAll"],
        R: [1, [4, "0"]],
        G: [1, [4, "255"]],
        B: [1, [4, "0"]],
      },
      fields: {},
    },
    oledDist: {
      opcode: "classroom5016_oled",
      next: null,
      inputs: { ROW: [1, [4, "2"]], TEXT: [2, "dist"] },
      fields: {},
    },
    waitBlock: {
      opcode: "control_wait",
      next: null,
      inputs: { DURATION: [1, [5, "0.05"]] },
      fields: {},
    },
  });

  const compiled = compileStandaloneTargets(targets);
  assert.equal(compiled.ok, true, compiled.errors.join("; "));
  assert.equal(compiled.errors.length, 0);
  assert.ok(compiled.bytecode.length > 20 && compiled.bytecode.length < 200);
  assert.equal(compiled.payload[0], 0x59);
  assert.equal(compiled.payload[1], 0x5a);
  assert.ok(compiled.hexChunks.length >= 1);
  assert.ok(compiled.hexChunks.every((c) => c.command.startsWith("S 70 ")));
});

test("compiler reports clear errors for missing hat, AI blocks, and Chinese OLED text", () => {
  const empty = compileStandaloneTargets([{ name: "角色1", isStage: false, blocks: {} }]);
  assert.equal(empty.ok, false);
  assert.match(empty.errors[0], /當綠旗被點擊/);

  const withAiAndChinese = compileStandaloneTargets(
    makeFlagTargets({
      hat: { opcode: "event_whenflagclicked", next: "ai", inputs: {}, fields: {} },
      ai: { opcode: "classroomAI_classify", next: "oled", inputs: {}, fields: {} },
      oled: {
        opcode: "classroom5016_oled",
        next: null,
        inputs: { ROW: [1, [4, "1"]], TEXT: [1, [10, "你好"]] },
        fields: {},
      },
    }),
  );
  assert.equal(withAiAndChinese.ok, false);
  assert.ok(withAiAndChinese.errors.some((e) => e.includes("AI 辨識")));
  assert.ok(withAiAndChinese.errors.some((e) => e.includes("中文字")));
});

test("inspectFirmware detects capability 70 (standaloneVm)", () => {
  const withVm = inspectFirmware("Arduino:3.1.0", "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70:5");
  assert.equal(withVm.compatible, true);
  assert.equal(withVm.oledBitmap, true);
  assert.equal(withVm.standaloneVm, true);

  const withoutVm = inspectFirmware("Arduino:3.1.0", "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60:5");
  assert.equal(withoutVm.compatible, true);
  assert.equal(withoutVm.standaloneVm, false);
});

test("BoardSession uploads, verifies, runs, stops, and clears standalone program on SimulatorTransport", async () => {
  const sim = new SimulatorTransport();
  const session = new BoardSession({ simulatorTransport: sim });
  await session.connectSimulator();

  const compiled = compileStandaloneTargets(
    makeFlagTargets({
      hat: { opcode: "event_whenflagclicked", next: "led", inputs: {}, fields: {} },
      led: {
        opcode: "classroom5016_ledRGB",
        next: null,
        inputs: { R: [1, [4, "10"]], G: [1, [4, "20"]], B: [1, [4, "30"]] },
        fields: {},
      },
    }),
  );
  assert.equal(compiled.ok, true);

  const stages = [];
  const res = await session.uploadStandaloneProgram(compiled, {
    start: true,
    onProgress: (p) => stages.push(p.stage),
  });
  assert.equal(res.bytes, compiled.bytecode.length);
  assert.ok(stages.includes("write") && stages.includes("verify") && stages.includes("done"));

  const statusRunning = await session.getStandaloneStatus();
  assert.deepEqual(statusRunning, {
    supported: true,
    hasProgram: true,
    running: true,
    length: compiled.bytecode.length,
  });

  await session.stopStandalone();
  assert.equal((await session.getStandaloneStatus()).running, false);

  await session.clearStandalone();
  assert.deepEqual(await session.getStandaloneStatus(), {
    supported: true,
    hasProgram: false,
    running: false,
    length: 0,
  });
});

test("compiled Scratch blocks execute autonomously inside real YZES5016B.hex on avr8js", () => {
  const targets = makeFlagTargets({
    hat: { opcode: "event_whenflagclicked", next: "ifBlock", inputs: {}, fields: {} },
    ifBlock: {
      opcode: "control_if_else",
      next: null,
      inputs: {
        CONDITION: [2, "lt"],
        SUBSTACK: [2, "ledRed"],
        SUBSTACK2: [2, "ledBlue"],
      },
      fields: {},
    },
    lt: {
      opcode: "operator_lt",
      inputs: { OPERAND1: [2, "dist"], OPERAND2: [1, [4, "20"]] },
      fields: {},
    },
    dist: { opcode: "classroom5016_distance", inputs: {}, fields: {} },
    ledRed: {
      opcode: "classroom5016_ledRGB",
      next: null,
      inputs: { R: [1, [4, "100"]], G: [1, [4, "10"]], B: [1, [4, "5"]] },
      fields: {},
    },
    ledBlue: {
      opcode: "classroom5016_ledRGB",
      next: null,
      inputs: { R: [1, [4, "0"]], G: [1, [4, "0"]], B: [1, [4, "200"]] },
      fields: {},
    },
  });

  const compiled = compileStandaloneTargets(targets);
  assert.equal(compiled.ok, true);

  const avr = new AvrBoard("firmware/YZES5016B.hex");
  avr.echoUs = 570; // 10 cm (< 20 cm -> should trigger ledRed)
  for (const chunk of compiled.hexChunks) {
    assert.equal(avr.cmd(chunk.command, 400), "OK\r\n");
  }
  assert.equal(avr.cmd("S 71 1", 300), "OK\r\n");
  avr.run(120);
  // WS2812 byte order is GRB -> (10, 100, 5)
  assert.equal(avr.ws2812().slice(0, 3).join(","), "10,100,5");
});

function qunoButtonRgbProject() {
  return makeFlagTargets({
    hat: { opcode: "event_whenflagclicked", next: "forever", inputs: {}, fields: {} },
    forever: { opcode: "control_forever", next: null, inputs: { SUBSTACK: [2, "ifBlock"] }, fields: {} },
    ifBlock: {
      opcode: "control_if_else",
      next: null,
      inputs: { CONDITION: [2, "btn"], SUBSTACK: [2, "red"], SUBSTACK2: [2, "off"] },
      fields: {},
    },
    btn: { opcode: "quno_button", inputs: { SIDE: [1, "sideMenu"] }, fields: {} },
    sideMenu: { opcode: "quno_menu_buttons", shadow: true, inputs: {}, fields: { buttons: ["left"] } },
    red: {
      opcode: "quno_rgb",
      next: null,
      inputs: { R: [1, [4, "255"]], G: [1, [4, "0"]], B: [1, [4, "0"]] },
      fields: {},
    },
    off: { opcode: "quno_rgbOff", next: null, inputs: {}, fields: {} },
  });
}
const hasSeq = (bytes, seq) =>
  Array.from(bytes).some((_, i) => seq.every((v, j) => bytes[i + j] === v));

test("compiler turns Quno blocks into pin-addressed ops when board is quno", () => {
  const compiled = compileStandaloneTargets(qunoButtonRgbProject(), { board: "quno" });
  assert.equal(compiled.ok, true, compiled.errors.join("; "));
  assert.ok(hasSeq(compiled.bytecode, [OP.PIN_READ, 2, 0]));
  assert.ok(hasSeq(compiled.bytecode, [OP.PWM_WRITE, 10]));
  assert.ok(hasSeq(compiled.bytecode, [OP.PWM_WRITE, 9]));
  assert.ok(hasSeq(compiled.bytecode, [OP.PWM_WRITE, 11]));
});

test("compiler maps every Quno block to the board-default pins", () => {
  const blocks = {
    hat: { opcode: "event_whenflagclicked", next: "beep", inputs: {}, fields: {} },
    beep: { opcode: "quno_beep", next: "tone", inputs: { NOTE: [1, "n1"], SECONDS: [1, [4, "0.2"]] }, fields: {} },
    n1: { opcode: "quno_menu_notes", shadow: true, inputs: {}, fields: { notes: ["中音 Do"] } },
    tone: { opcode: "quno_tone", next: "silence", inputs: { NOTE: [1, "n1"] }, fields: {} },
    silence: { opcode: "quno_silence", next: "servo", inputs: {}, fields: {} },
    servo: { opcode: "quno_servo", next: "pw", inputs: { PIN: [1, "sp"], ANGLE: [2, "dist"] }, fields: {} },
    sp: { opcode: "quno_menu_servoPins", shadow: true, inputs: {}, fields: { servoPins: ["6"] } },
    dist: { opcode: "quno_distance", inputs: {}, fields: {} },
    pw: { opcode: "quno_pinWrite", next: "pwm", inputs: { PIN: [1, "op"], LEVEL: [1, "lv"] }, fields: {} },
    op: { opcode: "quno_menu_outputPins", shadow: true, inputs: {}, fields: { outputPins: ["13"] } },
    lv: { opcode: "quno_menu_levels", shadow: true, inputs: {}, fields: { levels: ["1"] } },
    pwm: { opcode: "quno_pwmWrite", next: null, inputs: { PIN: [1, "pp"], VALUE: [2, "ar"] }, fields: {} },
    pp: { opcode: "quno_menu_pwmPins", shadow: true, inputs: {}, fields: { pwmPins: ["5"] } },
    ar: { opcode: "quno_analogRead", inputs: { PIN: [1, "ap"] }, fields: {} },
    ap: { opcode: "quno_menu_analogPins", shadow: true, inputs: {}, fields: { analogPins: ["16"] } },
  };
  const compiled = compileStandaloneTargets(makeFlagTargets(blocks), { board: "quno" });
  assert.equal(compiled.ok, true, compiled.errors.join("; "));
  const b = compiled.bytecode;
  for (const seq of [[OP.BEEP_PIN, 3], [OP.TONE_PIN, 3], [OP.SILENCE_PIN, 3], [OP.READ_DIST_PINS, 14, 15],
    [OP.SERVO_PIN, 6], [OP.PIN_WRITE, 13], [OP.ANALOG_READ, 16], [OP.PWM_WRITE, 5]])
    assert.ok(hasSeq(b, seq), `missing ${seq}`);
  assert.ok(!b.includes(OP.BEEP) && !b.includes(OP.SERVO) && !b.includes(OP.READ_DIST));
});

test("compiler rejects a Quno pin outside the whitelist", () => {
  const blocks = {
    hat: { opcode: "event_whenflagclicked", next: "pw", inputs: {}, fields: {} },
    pw: { opcode: "quno_pinWrite", next: null, inputs: { PIN: [1, "op"], LEVEL: [1, [10, "1"]] }, fields: {} },
    op: { opcode: "quno_menu_outputPins", shadow: true, inputs: {}, fields: { outputPins: ["2"] } },
  };
  const compiled = compileStandaloneTargets(makeFlagTargets(blocks), { board: "quno" });
  assert.equal(compiled.ok, false);
  assert.ok(compiled.errors.some((e) => e.includes("Quno 積木的腳位不正確")));
});

test("compiler refuses cross-board projects in both directions", () => {
  const toFive = compileStandaloneTargets(qunoButtonRgbProject(), { board: "5016B" });
  assert.equal(toFive.ok, false);
  assert.ok(toFive.errors.some((e) => e.includes("作品含有 Quno 的積木，無法燒進 5016B")), toFive.errors.join("; "));
  const fiveProject = makeFlagTargets({
    hat: { opcode: "event_whenflagclicked", next: "off", inputs: {}, fields: {} },
    off: { opcode: "classroom5016_ledOff", next: null, inputs: {}, fields: {} },
  });
  assert.equal(compileStandaloneTargets(fiveProject).ok, true);
  const toQuno = compileStandaloneTargets(fiveProject, { board: "quno" });
  assert.equal(toQuno.ok, false);
  assert.ok(toQuno.errors.some((e) => e.includes("作品含有 5016B 的積木，無法燒進 Quno：關閉全部 RGB LED")), toQuno.errors.join("; "));
});

test("Quno needs capabilities 70 and 72 for standalone mode; 5016B only 70", () => {
  const caps = "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70";
  assert.equal(inspectFirmware("Arduino:3.1.0", `${caps}:6`).standaloneVm, false);
  assert.equal(inspectFirmware("Arduino:3.1.0", `${caps},72:6`).standaloneVm, true);
  assert.equal(inspectFirmware("Arduino:3.1.0", `${caps}:5`).standaloneVm, true);
});

function fakeBoardSession({ tag, caps }) {
  const session = new BoardSession({ simulatorTransport: new SimulatorTransport() });
  session.mode = "physical";
  const sent = [];
  let length = 0;
  session.sendCommand = async (cmd) => {
    sent.push(cmd);
    if (cmd === "G 10") return "Arduino:3.1.0\r\n";
    if (cmd === "G 1") return `${caps}:${tag}\r\n`;
    if (cmd === "G 70") return `1,0,${Math.max(0, length - 8)}\r\n`;
    if (cmd.startsWith("S 70 ")) length += (cmd.split(" ")[3].length / 2);
    return "OK\r\n";
  };
  return { session, sent, setLen: (n) => { length = n; } };
}
const BASE_CAPS = "10,11,13,14,16,21,25,26,31,32,44,45,48,54,60,70";

test("compiled program records which board it was compiled for", () => {
  assert.equal(compileStandaloneTargets(qunoButtonRgbProject(), { board: "quno" }).board, "quno");
});

test("standalone upload refuses a program compiled for the other board before touching the VM", async () => {
  const five = compileStandaloneTargets(makeFlagTargets({
    hat: { opcode: "event_whenflagclicked", next: "m", inputs: {}, fields: {} },
    m: { opcode: "classroom5016_motorStop", next: null, inputs: {}, fields: {} },
  }));
  assert.equal(five.ok, true);
  const { session, sent } = fakeBoardSession({ tag: 6, caps: BASE_CAPS + ",72" });
  await assert.rejects(session.uploadStandaloneProgram(five), /5016B.*Quno|Quno.*5016B/);
  assert.ok(!sent.includes("S 71 0"), sent.join(" | "));
});

test("standalone upload on a Quno without capability 72 asks for a firmware upgrade and never sends S 71 0", async () => {
  const quno = compileStandaloneTargets(qunoButtonRgbProject(), { board: "quno" });
  const { session, sent } = fakeBoardSession({ tag: 6, caps: BASE_CAPS });
  await assert.rejects(session.uploadStandaloneProgram(quno), (err) => err.needsFirmwareUpgrade === true);
  assert.ok(!sent.includes("S 71 0"), sent.join(" | "));
});

test("standalone upload proceeds on a Quno with capabilities 70 and 72", async () => {
  const quno = compileStandaloneTargets(qunoButtonRgbProject(), { board: "quno" });
  const { session, sent } = fakeBoardSession({ tag: 6, caps: BASE_CAPS + ",72" });
  const res = await session.uploadStandaloneProgram(quno);
  assert.equal(res.bytes, quno.bytecode.length);
  assert.ok(sent.includes("S 71 1"));
});

test("board-neutral messages: disconnected session and old firmware do not name 5016B", async () => {
  const session = new BoardSession({ simulatorTransport: new SimulatorTransport() });
  await assert.rejects(session.sendCommand("G 10"), (e) => e.message === "請先連接電控板");
  const quno = compileStandaloneTargets(qunoButtonRgbProject(), { board: "quno" });
  await assert.rejects(session.uploadStandaloneProgram(quno), (e) => !/5016B/.test(e.message));
});
