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
