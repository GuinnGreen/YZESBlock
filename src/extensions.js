import { palette } from "./theme.js";
import {
  NOTES,
  QUNO_OUTPUT_PINS,
  QUNO_INPUT_PINS,
  QUNO_ANALOG_PINS,
  QUNO_PWM_PINS,
  QUNO_SERVO_PINS,
} from "./board.js";
import { Cancelled, numeric } from "./core.js";
const n = (defaultValue) => ({ type: "number", defaultValue });
const s = (defaultValue, menu) => ({
  type: "string",
  defaultValue,
  ...(menu ? { menu } : {}),
});
const command = (opcode, text, args = {}) => ({
  opcode,
  text,
  blockType: "command",
  arguments: args,
});
// Keep older .sb3 blocks executable without offering them for new scripts.
const legacyCommand = (...args) => ({ ...command(...args), hideFromPalette: true });
const reporter = (opcode, text, args = {}, boolean = false) => ({
  opcode,
  text,
  blockType: boolean ? "Boolean" : "reporter",
  arguments: args,
});
// Toolbox-only labels: existing block opcodes and saved projects are unchanged.
export const hardwareGroups = [
  ["setStripRGB", "RGB 燈條"],
  ["matrix", "8×8 LED 矩陣"],
  ["oled", "OLED（4 列 × 21 字，英數符號）"],
  ["beep", "蜂鳴器"],
  ["servo", "伺服馬達"],
  ["motor", "直流馬達"],
  ["distance", "超音波感測器"],
  ["temperature", "溫溼度感測器"],
  ["light", "光照度感測器"],
  ["x", "搖桿"],
  ["hall", "磁力感測器"],
];
export const aiGroups = [
  ["cameraOn", "攝影機"],
  ["micOn", "麥克風"],
  ["classify", "辨識結果"],
];
export const qunoGroups = [
  ["button", "板上零件"],
  ["servo", "外接零件"],
  ["pinWrite", "腳位"],
];
export const BOARD_CATEGORIES = { "5016B": "classroom5016", quno: "quno" };
// Only the connected board's category is shown; the other stays registered so projects still load.
export function filterBoardCategories(items, boardType) {
  const hidden = Object.entries(BOARD_CATEGORIES)
    .filter(([type]) => type !== boardType)
    .map(([, id]) => id);
  return items.filter((item) => !hidden.includes(item.id));
}
export const labelQunoXML = (xml) => labelGroupsXML(xml, "quno", qunoGroups);
const BOARD_NAMES = { "5016B": "5016B", quno: "Quno" };
// When a loaded project only uses the other board's blocks, say so right away instead of
// waiting for the green flag. Returns "" when the project fits the current board.
export function projectBoardNotice(targets, boardType) {
  const used = new Set();
  for (const target of targets || [])
    for (const block of Object.values(target?.blocks?._blocks || {})) {
      const op = block?.opcode || "";
      if (op.includes("_menu_")) continue;
      if (op.startsWith("classroom5016_")) used.add("5016B");
      else if (op.startsWith("quno_")) used.add("quno");
    }
  const current = boardType === "quno" ? "quno" : "5016B";
  if (used.size !== 1 || used.has(current)) return "";
  const other = [...used][0];
  return `這個作品用的是 ${BOARD_NAMES[other]} 的積木，目前是 ${BOARD_NAMES[current]} 積木；請接上 ${BOARD_NAMES[other]} 再執行`;
}
const pinText = (pin) => (pin >= 14 ? `A${pin - 14}` : String(pin));
const pinMenu = (pins) => ({
  acceptReporters: false,
  items: pins.map((pin) => ({ text: pinText(pin), value: String(pin) })),
});
export const labelHardwareXML = (xml) =>
  labelGroupsXML(xml, "classroom5016", hardwareGroups);
export const labelAIXML = (xml) => labelGroupsXML(xml, "classroomAI", aiGroups);
function labelGroupsXML(xml, extensionId, groups) {
  for (const [index, [opcode, label]] of groups.entries()) {
    const block = `<block type="${extensionId}_${opcode}"`;
    xml = xml.replace(
      block,
      `${index ? '<sep gap="24"/>' : ""}<label text="${label}" gap="12"/>${block}`,
    );
  }
  return xml;
}
export function extensions(app) {
  const board = app.board,
    ai = app.ai;
  const protect = (fn, hardware = false) =>
    function (args, util) {
      const context = {thread: util?.thread};
      try {
        if (hardware && util?.thread) app.hardwareThreads.add(util.thread);
        const value = fn(args, util);
        return value?.then ? value.catch((e) => fail(e, context)) : value;
      } catch (e) {
        return fail(e, context);
      }
    };
  function fail(error, util) {
    if (!(error instanceof Cancelled)) {
      if (error.cameraOpenFailed) app.ui.cameraError(error);
      else app.notify(error.message || "執行失敗");
    }
    if (util?.thread) app.vm.runtime._stopThread(util.thread);
    return "";
  }
  const monitorReads = new Map();
  // Blocks of one board never send commands to the other board.
  const onBoard = (type, fn) =>
    function (...args) {
      const current = board.boardType || "5016B";
      // A ticked stage monitor re-runs every frame: stay quiet rather than repeat the error.
      if (current !== type && args[1]?.thread?.updateMonitor) return "";
      if (current !== type && board.firmwareBlocked)
        throw Error(`這是 ${BOARD_NAMES[type]} 的積木，請接上 ${BOARD_NAMES[type]} 再執行`);
      if (current !== type)
        throw Error(`這是 ${BOARD_NAMES[type]} 的積木，目前連的是 ${BOARD_NAMES[current]}`);
      return fn.apply(this, args);
    };
  // A ticked stage monitor re-runs every frame: share one read per 300 ms and stay quiet on failure.
  const monitored = (key, util, read) => {
    if (!util?.thread?.updateMonitor) return read();
    const last = monitorReads.get(key);
    if (last && Date.now() - last.at < 300) return last.value;
    const value = read().catch(() => "");
    monitorReads.set(key, { at: Date.now(), value });
    return value;
  };
  const hardware = {
    getInfo() {
      return {
        id: "classroom5016",
        name: "電控板",
        color1: palette.classroom5016[0],
        color2: palette.classroom5016[1],
        color3: palette.classroom5016[2],
        blocks: [
          command("setStripRGB", "RGB 燈條 [TARGET] 設為 紅(R) [R] 綠(G) [G] 藍(B) [B]", {
            TARGET: s("all", "stripTargets"),
            R: n(0),
            G: n(0),
            B: n(0),
          }),
          legacyCommand("ledAll", "全部 RGB LED 顯示 [COLOR]", {
            COLOR: { type: "color", defaultValue: "#ff8800" },
          }),
          legacyCommand("ledRGB", "全部 RGB LED 設為 R [R] G [G] B [B]", {
            R: n(0),
            G: n(0),
            B: n(0),
          }),
          legacyCommand("ledOne", "第 [INDEX] 顆 RGB LED 顯示 [COLOR]", {
            INDEX: n(1),
            COLOR: { type: "color", defaultValue: "#ff8800" },
          }),
          legacyCommand("ledOneRGB", "第 [INDEX] 顆 RGB LED 設為 R [R] G [G] B [B]", {
            INDEX: n(1),
            R: n(0),
            G: n(0),
            B: n(0),
          }),
          legacyCommand("brightness", "RGB LED 亮度 [VALUE] %", { VALUE: n(100) }),
          command("ledOff", "關閉全部 RGB LED"),
          command("matrix", "8×8 LED 顯示 [BITS]", {
            BITS: { type: "matrix", defaultValue: "0".repeat(64) },
          }),
          command("matrixClear", "清空 8×8 LED"),
          command("oled", "OLED 第 [ROW] 列顯示 [TEXT]", {
            ROW: n(1),
            TEXT: s("Hello"),
          }),
          command("oledClear", "清除 OLED 螢幕"),
          command("beep", "播放 [NOTE] [SECONDS] 秒並等待", {
            NOTE: s("中音 Do", "notes"),
            SECONDS: n(0.5),
          }),
          command("tone", "持續播放 [NOTE]", { NOTE: s("中音 Do", "notes") }),
          command("silence", "停止蜂鳴器"),
          command("servo", "伺服馬達轉到 [ANGLE] 度", { ANGLE: n(90) }),
          command("motor", "直流馬達 [DIRECTION] 速度 [SPEED] %", {
            DIRECTION: s("正轉", "direction"),
            SPEED: n(50),
          }),
          command("motorStop", "停止直流馬達"),
          reporter("distance", "目前距離（公分）"),
          reporter("temperature", "目前溫度（°C）"),
          reporter("humidity", "目前溼度（%）"),
          reporter("light", "目前光照度"),
          reporter("x", "搖桿 X 值"),
          reporter("y", "搖桿 Y 值"),
          reporter("joystickPressed", "搖桿按下了嗎？", {}, true),
          reporter("hall", "目前磁力感測值"),
        ],
        menus: {
          stripTargets: {
            acceptReporters: true,
            items: [
              { text: "全部", value: "all" },
              ...Array.from({ length: 8 }, (_, i) => ({ text: `第 ${i + 1} 顆`, value: String(i + 1) })),
            ],
          },
          notes: { acceptReporters: false, items: Object.keys(NOTES) },
          direction: { acceptReporters: false, items: ["正轉", "反轉"] },
        },
      };
    },
    setStripRGB: protect((a) => a.TARGET === "all"
      ? board.ledRGB(a.R, a.G, a.B)
      : board.ledOneRGB(a.TARGET, a.R, a.G, a.B)),
    ledAll: protect((a) => board.led(0, a.COLOR)),
    ledRGB: protect((a) => board.ledRGB(a.R, a.G, a.B)),
    // Clamp here: a computed 0 (e.g. "i mod 8") must not mean "all LEDs".
    ledOne: protect((a) => board.led(Math.round(numeric(a.INDEX, 1, 8)), a.COLOR)),
    ledOneRGB: protect((a) => board.ledOneRGB(a.INDEX, a.R, a.G, a.B)),
    brightness: protect((a) => board.brightness(a.VALUE)),
    ledOff: protect(() => board.led(0, "#000000")),
    matrix: protect((a) => board.matrix(a.BITS)),
    matrixClear: protect(() => board.matrix("0".repeat(64))),
    oled: protect((a) => board.oled(a.ROW, a.TEXT)),
    oledClear: protect(() => board.clearOLED()),
    beep: protect((a) => board.beep(a.NOTE, a.SECONDS)),
    tone: protect((a) => board.tone(a.NOTE)),
    silence: protect(() => board.silence()),
    servo: protect((a) => board.servo(a.ANGLE)),
    motor: protect((a) => board.motor(a.DIRECTION, a.SPEED)),
    motorStop: protect(() => board.motor("正轉", 0)),
  };
  for (const kind of [
    "distance",
    "temperature",
    "humidity",
    "light",
    "x",
    "y",
    "joystickPressed",
    "hall",
  ])
    hardware[kind] = protect((a, util) => {
      if (!util?.thread?.updateMonitor) return board.read(kind);
      // A ticked stage monitor re-runs every frame. Share one read per 300 ms and stay
      // quiet on failure, so it neither floods the serial queue nor keeps a toast on screen.
      const last = monitorReads.get(kind);
      if (last && Date.now() - last.at < 300) return last.value;
      const value = board.read(kind).catch(() => "");
      monitorReads.set(kind, { at: Date.now(), value });
      return value;
    });
  for (const [key, value] of Object.entries(hardware))
    if (key !== "getInfo" && typeof value === "function")
      hardware[key] = protect(onBoard("5016B", value), true);
  const quno = {
    getInfo() {
      return {
        id: "quno",
        name: "Quno",
        color1: palette.quno[0],
        color2: palette.quno[1],
        color3: palette.quno[2],
        blocks: [
          reporter("button", "[SIDE] 被按下？", { SIDE: s("left", "buttons") }, true),
          command("rgb", "RGB 燈設為 紅 [R] 綠 [G] 藍 [B]", { R: n(255), G: n(0), B: n(0) }),
          command("rgbOff", "關閉 RGB 燈"),
          command("beep", "蜂鳴器播放 [NOTE] [SECONDS] 秒並等待", {
            NOTE: s("中音 Do", "notes"),
            SECONDS: n(0.5),
          }),
          command("tone", "蜂鳴器持續播放 [NOTE]", { NOTE: s("中音 Do", "notes") }),
          command("silence", "停止蜂鳴器"),
          reporter("distance", "超音波距離（公分）"),
          command("servo", "伺服馬達 腳位 [PIN] 轉到 [ANGLE] 度", {
            PIN: s("6", "servoPins"),
            ANGLE: n(90),
          }),
          command("pinWrite", "數位腳位 [PIN] 輸出 [LEVEL]", {
            PIN: s("13", "outputPins"),
            LEVEL: s("1", "levels"),
          }),
          reporter("pinRead", "數位腳位 [PIN] 讀取", { PIN: s("13", "inputPins") }, true),
          reporter("analogRead", "類比腳位 [PIN] 讀取", { PIN: s("16", "analogPins") }),
          command("pwmWrite", "PWM 腳位 [PIN] 輸出 [VALUE]", {
            PIN: s("5", "pwmPins"),
            VALUE: n(0),
          }),
        ],
        menus: {
          buttons: {
            acceptReporters: false,
            items: [
              { text: "左鍵（紅）", value: "left" },
              { text: "右鍵（藍）", value: "right" },
            ],
          },
          notes: { acceptReporters: false, items: Object.keys(NOTES) },
          levels: {
            acceptReporters: false,
            items: [
              { text: "高", value: "1" },
              { text: "低", value: "0" },
            ],
          },
          outputPins: pinMenu(QUNO_OUTPUT_PINS),
          inputPins: pinMenu(QUNO_INPUT_PINS),
          analogPins: pinMenu(QUNO_ANALOG_PINS),
          pwmPins: pinMenu(QUNO_PWM_PINS),
          servoPins: pinMenu(QUNO_SERVO_PINS),
        },
      };
    },
    button: (a, util) => monitored("button:" + a.SIDE, util, () => board.qunoButton(a.SIDE)),
    rgb: (a) => board.qunoRGB(a.R, a.G, a.B),
    rgbOff: () => board.qunoRGB(0, 0, 0),
    beep: (a) => board.qunoBeep(a.NOTE, a.SECONDS),
    tone: (a) => board.qunoTone(a.NOTE),
    silence: () => board.qunoSilence(),
    distance: (a, util) => monitored("quno:distance", util, () => board.qunoDistance()),
    servo: (a) => board.qunoServo(a.PIN, a.ANGLE),
    pinWrite: (a) => board.qunoPinWrite(a.PIN, a.LEVEL),
    pinRead: (a, util) => monitored("pin:" + a.PIN, util, () => board.qunoPinRead(a.PIN)),
    analogRead: (a, util) => monitored("analog:" + a.PIN, util, () => board.qunoAnalogRead(a.PIN)),
    pwmWrite: (a) => board.qunoPwmWrite(a.PIN, a.VALUE),
  };
  for (const [key, value] of Object.entries(quno))
    if (key !== "getInfo" && typeof value === "function")
      quno[key] = protect(onBoard("quno", value), true);
  const intelligence = {
    getInfo() {
      return {
        id: "classroomAI",
        name: "AI 辨識",
        color1: palette.classroomAI[0],
        color2: palette.classroomAI[1],
        color3: palette.classroomAI[2],
        blocks: [
          // Models are loaded from the AI panel above the stage. These two stay registered
          // (hidden from the toolbox) so older projects that contain them still open and run.
          { ...command("loadLink", "載入 AI 模型 [LINK]", {
            LINK: s("https://teachablemachine.withgoogle.com/models/模型代碼/"),
          }), hideFromPalette: true },
          { ...command("loadZIP", "匯入 AI 模型 ZIP"), hideFromPalette: true },
          { ...reporter("ready", "模型已就緒？", {}, true), hideFromPalette: true },
          command("cameraOn", "開啟攝影機"),
          command("cameraOff", "關閉攝影機"),
          command("transparency", "攝影機透明度 [VALUE] %", { VALUE: n(0) }),
          command("micOn", "開啟麥克風"),
          command("micOff", "關閉麥克風"),
          command("classify", "辨識一次並等待"),
          reporter("result", "辨識結果"),
          reporter("confidence", "辨識信心度（0～100）"),
          reporter("score", "類別 [LABEL] 的信心度", {
            LABEL: s("請先載入模型", "classes"),
          }),
        ],
        menus: { classes: { acceptReporters: true, items: "classItems" } },
      };
    },
    classItems() {
      const labels = ai.model?.labels || [];
      for (const target of app.vm.runtime.targets)
        for (const b of Object.values(target.blocks._blocks || {}))
          if (
            b.opcode === "classroomAI_menu_classes" &&
            b.fields?.classes?.value
          )
            app.classHistory.add(b.fields.classes.value);
      const missing = [...app.classHistory]
        .filter((x) => !labels.includes(x) && x !== "請先載入模型")
        .map((value) => ({ text: value + "（不存在，請重新選擇）", value }));
      return [...(labels.length ? labels : ["請先載入模型"]), ...missing];
    },
    loadLink: protect((a) => app.loadLink(a.LINK)),
    loadZIP: protect(() => app.chooseZIP()),
    cameraOn: protect(() => app.media.cameraOn()),
    cameraOff: protect(() => app.media.cameraOff()),
    transparency: protect((a) => app.media.transparency(a.VALUE)),
    micOn: protect(() => app.media.microphoneOn(ai.model)),
    micOff: protect(() => app.media.microphoneOff()),
    classify: protect(() => ai.classify()),
    result: () => ai.result,
    confidence: () => ai.confidence,
    score: protect((a) => ai.score(a.LABEL)),
    ready: () => !!ai.model,
  };
  return [hardware, intelligence, quno];
}
