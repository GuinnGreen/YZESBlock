import { palette } from "./theme.js";
import { NOTES } from "./board.js";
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
      hardware[key] = protect(value, true);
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
  return [hardware, intelligence];
}
