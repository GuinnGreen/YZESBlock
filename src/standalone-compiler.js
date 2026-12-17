import { NOTES } from "./board.js";

export const VM_EE_MAX = 900;
export const VM_HDR_SIZE = 8;
export const VM_CODE_MAX = VM_EE_MAX - VM_HDR_SIZE; // 892 bytes
export const VM_MAX_VARS = 16;

export const OP = {
  PUSH_I16: 0x01,
  PUSH_F32: 0x02,
  POP: 0x03,
  GET_VAR: 0x04,
  SET_VAR: 0x05,
  CHG_VAR: 0x06,
  ADD: 0x10,
  SUB: 0x11,
  MUL: 0x12,
  DIV: 0x13,
  MOD: 0x14,
  EQ: 0x15,
  LT: 0x16,
  GT: 0x17,
  AND: 0x18,
  OR: 0x19,
  NOT: 0x1a,
  RANDOM: 0x1b,
  ROUND: 0x1c,
  ABS: 0x1d,
  FLOOR: 0x1e,
  CEIL: 0x1f,
  JMP: 0x20,
  JZ: 0x21,
  WAIT_MS: 0x22,
  HALT: 0x23,
  LED_RGB: 0x30,
  LED_OFF: 0x31,
  MATRIX_8X8: 0x32,
  MATRIX_CLEAR: 0x33,
  OLED_TEXT: 0x34,
  OLED_NUM: 0x35,
  OLED_CLEAR: 0x36,
  BEEP: 0x37,
  TONE: 0x38,
  SILENCE: 0x39,
  SERVO: 0x3a,
  MOTOR: 0x3b,
  READ_DIST: 0x40,
  READ_TEMP: 0x41,
  READ_HUM: 0x42,
  READ_LIGHT: 0x43,
  READ_JOY_X: 0x44,
  READ_JOY_Y: 0x45,
  READ_JOY_BTN: 0x46,
  READ_HALL: 0x47,
  PIN_WRITE: 0x50,
  PIN_READ: 0x51,
  ANALOG_READ: 0x52,
  PWM_WRITE: 0x53,
  TONE_PIN: 0x54,
  SILENCE_PIN: 0x55,
  BEEP_PIN: 0x56,
  SERVO_PIN: 0x57,
  READ_DIST_PINS: 0x58,
};

const SENSOR_OPS = {
  classroom5016_distance: OP.READ_DIST,
  classroom5016_temperature: OP.READ_TEMP,
  classroom5016_humidity: OP.READ_HUM,
  classroom5016_light: OP.READ_LIGHT,
  classroom5016_x: OP.READ_JOY_X,
  classroom5016_y: OP.READ_JOY_Y,
  classroom5016_joystickPressed: OP.READ_JOY_BTN,
  classroom5016_hall: OP.READ_HALL,
};

const UNSUPPORTED_LABELS = {
  classroomAI_: "AI 辨識積木需要電腦端攝影機／麥克風推論，無法獨立燒錄至 Arduino",
  motion_: "角色移動積木屬於電腦舞台動畫，獨立執行模式不會執行",
  looks_: "外觀／造型積木屬於電腦舞台動畫，獨立執行模式不會執行",
  sound_: "電腦音效積木無法在 Arduino 獨立播放（請改用電控板蜂鳴器積木）",
};

export function fletcher16(bytes) {
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % 255;
    s2 = (s2 + s1) % 255;
  }
  return ((s2 << 8) | s1) & 0xffff;
}

export function buildStandalonePayload(bytecode, { autoRun = true } = {}) {
  const code = bytecode instanceof Uint8Array ? bytecode : Uint8Array.from(bytecode);
  if (code.length === 0) throw Error("沒有可燒錄的積木程式內容。");
  if (code.length > VM_CODE_MAX) {
    throw Error(`程式編譯後為 ${code.length} 位元組，超出 5016B 離線空間上限（${VM_CODE_MAX} 位元組），請精簡積木。`);
  }
  const meta = [0x01, autoRun ? 0x01 : 0x00, code.length & 0xff, (code.length >> 8) & 0xff];
  const checksumInput = new Uint8Array(meta.length + code.length);
  checksumInput.set(meta, 0);
  checksumInput.set(code, meta.length);
  const csum = fletcher16(checksumInput);

  const payload = new Uint8Array(VM_HDR_SIZE + code.length);
  payload[0] = 0x59; // 'Y'
  payload[1] = 0x5a; // 'Z'
  payload.set(meta, 2);
  payload[6] = csum & 0xff;
  payload[7] = (csum >> 8) & 0xff;
  payload.set(code, VM_HDR_SIZE);
  return payload;
}

export function chunkPayloadForSerial(payload, chunkSize = 48) {
  const bytes = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join("");
    chunks.push({ offset, length: slice.length, command: `S 70 ${offset} ${hex}` });
  }
  return chunks;
}

export function extractTargetsFromVM(vm) {
  const runtimeTargets = vm?.runtime?.targets || [];
  return runtimeTargets.map((target) => {
    const rawBlocks = target.blocks?._blocks || {};
    const blocks = {};
    for (const [id, b] of Object.entries(rawBlocks)) {
      if (!b) continue;
      const inputs = {};
      for (const [k, inp] of Object.entries(b.inputs || {})) {
        inputs[k] = {
          block: inp?.block ?? null,
          shadow: inp?.shadow ?? null,
        };
      }
      const fields = {};
      for (const [k, fld] of Object.entries(b.fields || {})) {
        fields[k] = {
          value: fld?.value,
          id: fld?.id ?? null,
        };
      }
      blocks[id] = {
        id,
        opcode: b.opcode,
        next: b.next ?? null,
        parent: b.parent ?? null,
        topLevel: !!b.topLevel,
        shadow: !!b.shadow,
        inputs,
        fields,
      };
    }
    return {
      name: target.sprite?.name || (target.isStage ? "舞台" : "角色"),
      isStage: !!target.isStage,
      blocks,
    };
  });
}

function parseColorHex(raw) {
  const text = String(raw ?? "").trim().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3");
  if (!/^#[0-9a-f]{6}$/i.test(text)) return null;
  return [1, 3, 5].map((i) => Number.parseInt(text.slice(i, i + 2), 16));
}

function parseMatrixBytes(raw) {
  let bits = String(raw ?? "").trim();
  if (/^[01]{25}$/.test(bits)) {
    bits = bits.match(/.{5}/g).map((row) => row.padEnd(8, "0")).join("").padEnd(64, "0");
  }
  if (!/^[01]{64}$/.test(bits)) return null;
  const rows = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    rows[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return rows;
}

class Emitter {
  constructor() {
    this.bytes = [];
  }
  u8(v) {
    this.bytes.push(v & 0xff);
  }
  u16(v) {
    this.bytes.push(v & 0xff, (v >> 8) & 0xff);
  }
  i16(v) {
    const clamped = Math.max(-32768, Math.min(32767, Math.round(v)));
    this.u16(clamped & 0xffff);
  }
  f32(v) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setFloat32(0, Number(v), true);
    for (const b of new Uint8Array(buf)) this.bytes.push(b);
  }
  pushNumber(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) {
      this.u8(OP.PUSH_I16);
      this.i16(0);
      return;
    }
    if (Number.isInteger(n) && n >= -32768 && n <= 32767) {
      this.u8(OP.PUSH_I16);
      this.i16(n);
    } else {
      this.u8(OP.PUSH_F32);
      this.f32(n);
    }
  }
  pos() {
    return this.bytes.length;
  }
  emitJumpPlaceholder(opcode) {
    this.u8(opcode);
    const patchAt = this.pos();
    this.u16(0);
    return patchAt;
  }
  patchJump(patchAt, targetAddr = this.pos()) {
    this.bytes[patchAt] = targetAddr & 0xff;
    this.bytes[patchAt + 1] = (targetAddr >> 8) & 0xff;
  }
}

function getInputBlockId(block, name) {
  const inp = block?.inputs?.[name];
  if (!inp) return null;
  if (typeof inp === "object" && !Array.isArray(inp)) {
    return inp.block || inp.shadow || null;
  }
  // Serialized Scratch project.json array format: [shadowStatus, blockIdOrLiteral, ...]
  if (Array.isArray(inp)) {
    return typeof inp[1] === "string" ? inp[1] : null;
  }
  return null;
}

function getInputLiteral(blocks, block, name) {
  const inp = block?.inputs?.[name];
  if (!inp) return undefined;
  if (Array.isArray(inp)) {
    if (Array.isArray(inp[1])) return inp[1][1];
    if (typeof inp[1] === "string") {
      const child = blocks[inp[1]];
      return extractShadowLiteral(child);
    }
    return undefined;
  }
  const id = inp.block || inp.shadow;
  if (!id) return undefined;
  return extractShadowLiteral(blocks[id]);
}

function extractShadowLiteral(b) {
  if (!b) return undefined;
  if (
    [
      "math_number",
      "math_whole_number",
      "math_positive_number",
      "math_integer",
      "math_angle",
    ].includes(b.opcode)
  ) {
    return b.fields?.NUM?.value ?? b.fields?.NUM?.[0];
  }
  if (b.opcode === "text") {
    return b.fields?.TEXT?.value ?? b.fields?.TEXT?.[0];
  }
  if (b.opcode === "colour_picker") {
    return b.fields?.COLOUR?.value ?? b.fields?.COLOUR?.[0];
  }
  if (b.opcode === "matrix") {
    return b.fields?.MATRIX?.value ?? b.fields?.MATRIX?.[0];
  }
  if (b.opcode?.includes("_menu_")) {
    const firstField = Object.values(b.fields || {})[0];
    return Array.isArray(firstField) ? firstField[0] : firstField?.value;
  }
  return undefined;
}

function getFieldValue(block, name) {
  const f = block?.fields?.[name];
  if (Array.isArray(f)) return f[0];
  return f?.value;
}

function describeUnsupported(opcode) {
  for (const [prefix, reason] of Object.entries(UNSUPPORTED_LABELS)) {
    if (opcode.startsWith(prefix)) return reason;
  }
  return `積木「${opcode}」尚未支援獨立燒錄模式`;
}

export function compileStandaloneTargets(targets, { autoRun = true } = {}) {
  const out = new Emitter();
  const warnings = [];
  const errors = [];
  const varMap = new Map();
  let tempCounter = 0;
  let compiledBlocks = 0;

  function allocVar(key) {
    if (varMap.has(key)) return varMap.get(key);
    if (varMap.size >= VM_MAX_VARS) {
      errors.push(`變數與重複迴圈合計超出上限（最多 ${VM_MAX_VARS} 個），請減少變數或巢狀重複次數。`);
      return 0;
    }
    const slot = varMap.size;
    varMap.set(key, slot);
    return slot;
  }

  function compileExpr(blocks, blockId, fallback = 0) {
    if (!blockId) {
      out.pushNumber(fallback);
      return;
    }
    const b = blocks[blockId];
    if (!b) {
      out.pushNumber(fallback);
      return;
    }
    const lit = extractShadowLiteral(b);
    if (lit !== undefined) {
      if (lit === "all") {
        out.pushNumber(-1);
      } else {
        out.pushNumber(Number(lit));
      }
      return;
    }
    compiledBlocks++;
    const op = b.opcode;
    if (op in SENSOR_OPS) {
      out.u8(SENSOR_OPS[op]);
      return;
    }
    if (op === "data_variable") {
      const name = String(getFieldValue(b, "VARIABLE") ?? "var");
      out.u8(OP.GET_VAR);
      out.u8(allocVar(`var:${name}`));
      return;
    }
    const binaryOps = {
      operator_add: ["NUM1", "NUM2", OP.ADD],
      operator_subtract: ["NUM1", "NUM2", OP.SUB],
      operator_multiply: ["NUM1", "NUM2", OP.MUL],
      operator_divide: ["NUM1", "NUM2", OP.DIV],
      operator_mod: ["NUM1", "NUM2", OP.MOD],
      operator_equals: ["OPERAND1", "OPERAND2", OP.EQ],
      operator_lt: ["OPERAND1", "OPERAND2", OP.LT],
      operator_gt: ["OPERAND1", "OPERAND2", OP.GT],
      operator_and: ["OPERAND1", "OPERAND2", OP.AND],
      operator_or: ["OPERAND1", "OPERAND2", OP.OR],
      operator_random: ["FROM", "TO", OP.RANDOM],
    };
    if (op in binaryOps) {
      const [lhs, rhs, code] = binaryOps[op];
      compileInputExpr(blocks, b, lhs, 0);
      compileInputExpr(blocks, b, rhs, 0);
      out.u8(code);
      return;
    }
    if (op === "operator_not") {
      compileInputExpr(blocks, b, "OPERAND", 0);
      out.u8(OP.NOT);
      return;
    }
    if (op === "operator_round") {
      compileInputExpr(blocks, b, "NUM", 0);
      out.u8(OP.ROUND);
      return;
    }
    if (op === "operator_mathop") {
      const fn = getFieldValue(b, "OPERATOR");
      compileInputExpr(blocks, b, "NUM", 0);
      if (fn === "abs") out.u8(OP.ABS);
      else if (fn === "floor") out.u8(OP.FLOOR);
      else if (fn === "ceiling") out.u8(OP.CEIL);
      else errors.push(`數學函式「${fn}」尚未支援獨立燒錄模式`);
      return;
    }
    errors.push(describeUnsupported(op));
    out.pushNumber(0);
  }

  function compileInputExpr(blocks, block, name, fallback = 0) {
    const inp = block?.inputs?.[name];
    if (!inp) {
      out.pushNumber(fallback);
      return;
    }
    if (Array.isArray(inp)) {
      if (Array.isArray(inp[1])) {
        out.pushNumber(Number(inp[1][1]));
        return;
      }
      if (typeof inp[1] === "string") {
        compileExpr(blocks, inp[1], fallback);
        return;
      }
      out.pushNumber(fallback);
      return;
    }
    const id = inp.block || inp.shadow;
    compileExpr(blocks, id, fallback);
  }

  function compileStack(blocks, startId) {
    let cur = startId;
    while (cur) {
      const b = blocks[cur];
      if (!b) break;
      compiledBlocks++;
      const op = b.opcode;

      if (op === "control_wait") {
        compileInputExpr(blocks, b, "DURATION", 1);
        out.pushNumber(1000);
        out.u8(OP.MUL);
        out.u8(OP.WAIT_MS);
      } else if (op === "control_forever") {
        const loopStart = out.pos();
        compileStack(blocks, getInputBlockId(b, "SUBSTACK"));
        out.u8(OP.JMP);
        out.u16(loopStart);
      } else if (op === "control_repeat") {
        const slot = allocVar(`__rep_${tempCounter++}`);
        compileInputExpr(blocks, b, "TIMES", 10);
        out.u8(OP.SET_VAR);
        out.u8(slot);
        const loopStart = out.pos();
        out.u8(OP.GET_VAR);
        out.u8(slot);
        out.pushNumber(0);
        out.u8(OP.GT);
        const exitPatch = out.emitJumpPlaceholder(OP.JZ);
        compileStack(blocks, getInputBlockId(b, "SUBSTACK"));
        out.pushNumber(-1);
        out.u8(OP.CHG_VAR);
        out.u8(slot);
        out.u8(OP.JMP);
        out.u16(loopStart);
        out.patchJump(exitPatch);
      } else if (op === "control_if") {
        compileInputExpr(blocks, b, "CONDITION", 0);
        const skipPatch = out.emitJumpPlaceholder(OP.JZ);
        compileStack(blocks, getInputBlockId(b, "SUBSTACK"));
        out.patchJump(skipPatch);
      } else if (op === "control_if_else") {
        compileInputExpr(blocks, b, "CONDITION", 0);
        const elsePatch = out.emitJumpPlaceholder(OP.JZ);
        compileStack(blocks, getInputBlockId(b, "SUBSTACK"));
        const endPatch = out.emitJumpPlaceholder(OP.JMP);
        out.patchJump(elsePatch);
        compileStack(blocks, getInputBlockId(b, "SUBSTACK2"));
        out.patchJump(endPatch);
      } else if (op === "control_wait_until") {
        const loopStart = out.pos();
        compileInputExpr(blocks, b, "CONDITION", 1);
        out.u8(OP.NOT);
        const donePatch = out.emitJumpPlaceholder(OP.JZ);
        out.pushNumber(10);
        out.u8(OP.WAIT_MS);
        out.u8(OP.JMP);
        out.u16(loopStart);
        out.patchJump(donePatch);
      } else if (op === "control_repeat_until") {
        const loopStart = out.pos();
        compileInputExpr(blocks, b, "CONDITION", 1);
        out.u8(OP.NOT);
        const donePatch = out.emitJumpPlaceholder(OP.JZ);
        compileStack(blocks, getInputBlockId(b, "SUBSTACK"));
        out.u8(OP.JMP);
        out.u16(loopStart);
        out.patchJump(donePatch);
      } else if (op === "control_stop") {
        out.u8(OP.HALT);
      } else if (op === "data_setvariableto") {
        const name = String(getFieldValue(b, "VARIABLE") ?? "var");
        compileInputExpr(blocks, b, "VALUE", 0);
        out.u8(OP.SET_VAR);
        out.u8(allocVar(`var:${name}`));
      } else if (op === "data_changevariableby") {
        const name = String(getFieldValue(b, "VARIABLE") ?? "var");
        compileInputExpr(blocks, b, "VALUE", 1);
        out.u8(OP.CHG_VAR);
        out.u8(allocVar(`var:${name}`));
      } else if (op === "classroom5016_setStripRGB") {
        const targetLit = getInputLiteral(blocks, b, "TARGET");
        if (targetLit === "all") {
          out.pushNumber(-1);
        } else if (targetLit !== undefined && !Number.isNaN(Number(targetLit))) {
          out.pushNumber(Math.max(0, Math.min(7, Math.round(Number(targetLit)) - 1)));
        } else {
          compileInputExpr(blocks, b, "TARGET", 1);
          out.pushNumber(1);
          out.u8(OP.SUB);
        }
        compileInputExpr(blocks, b, "R", 0);
        compileInputExpr(blocks, b, "G", 0);
        compileInputExpr(blocks, b, "B", 0);
        out.u8(OP.LED_RGB);
      } else if (op === "classroom5016_ledRGB") {
        out.pushNumber(-1);
        compileInputExpr(blocks, b, "R", 0);
        compileInputExpr(blocks, b, "G", 0);
        compileInputExpr(blocks, b, "B", 0);
        out.u8(OP.LED_RGB);
      } else if (op === "classroom5016_ledOneRGB") {
        compileInputExpr(blocks, b, "INDEX", 1);
        out.pushNumber(1);
        out.u8(OP.SUB);
        compileInputExpr(blocks, b, "R", 0);
        compileInputExpr(blocks, b, "G", 0);
        compileInputExpr(blocks, b, "B", 0);
        out.u8(OP.LED_RGB);
      } else if (op === "classroom5016_ledAll" || op === "classroom5016_ledOne") {
        const rgb = parseColorHex(getInputLiteral(blocks, b, "COLOR"));
        if (!rgb) {
          errors.push("RGB 顏色積木在獨立模式只支援固定色塊（建議改用 R/G/B 數值積木）");
        } else {
          if (op === "classroom5016_ledAll") {
            out.pushNumber(-1);
          } else {
            compileInputExpr(blocks, b, "INDEX", 1);
            out.pushNumber(1);
            out.u8(OP.SUB);
          }
          out.pushNumber(rgb[0]);
          out.pushNumber(rgb[1]);
          out.pushNumber(rgb[2]);
          out.u8(OP.LED_RGB);
        }
      } else if (op === "classroom5016_ledOff") {
        out.u8(OP.LED_OFF);
      } else if (op === "classroom5016_matrix") {
        const rows = parseMatrixBytes(getInputLiteral(blocks, b, "BITS"));
        if (!rows) {
          errors.push("8×8 矩陣積木缺少有效圖案資料");
        } else {
          out.u8(OP.MATRIX_8X8);
          for (const row of rows) out.u8(row);
        }
      } else if (op === "classroom5016_matrixClear") {
        out.u8(OP.MATRIX_CLEAR);
      } else if (op === "classroom5016_oled") {
        const rowLit = getInputLiteral(blocks, b, "ROW");
        const row = Math.max(1, Math.min(4, Math.round(Number(rowLit ?? 1))));
        const textLit = getInputLiteral(blocks, b, "TEXT");
        if (textLit !== undefined) {
          const clean = String(textLit).replace(/[\r\n\x00-\x1f]/g, " ");
          if (/[^\x20-\x7e]/.test(clean)) {
            errors.push(`OLED 第 ${row} 列文字「${clean}」含中文字，離線獨立執行僅支援英文、數字與感測器數值。`);
          } else {
            const clipped = clean.slice(0, 21);
            out.u8(OP.OLED_TEXT);
            out.u8(row);
            out.u8(clipped.length);
            for (let i = 0; i < clipped.length; i++) out.u8(clipped.charCodeAt(i));
          }
        } else {
          // Dynamic reporter (sensor or variable) -> print numeric value on OLED!
          compileInputExpr(blocks, b, "TEXT", 0);
          out.u8(OP.OLED_NUM);
          out.u8(row);
        }
      } else if (op === "classroom5016_oledClear") {
        out.u8(OP.OLED_CLEAR);
      } else if (op === "classroom5016_beep") {
        const noteName = getInputLiteral(blocks, b, "NOTE");
        const freq = NOTES[noteName] ?? 262;
        out.pushNumber(freq);
        compileInputExpr(blocks, b, "SECONDS", 0.5);
        out.pushNumber(1000);
        out.u8(OP.MUL);
        out.u8(OP.BEEP);
      } else if (op === "classroom5016_tone") {
        const noteName = getInputLiteral(blocks, b, "NOTE");
        const freq = NOTES[noteName] ?? 262;
        out.pushNumber(freq);
        out.u8(OP.TONE);
      } else if (op === "classroom5016_silence") {
        out.u8(OP.SILENCE);
      } else if (op === "classroom5016_servo") {
        compileInputExpr(blocks, b, "ANGLE", 90);
        out.u8(OP.SERVO);
      } else if (op === "classroom5016_motor") {
        const dir = getInputLiteral(blocks, b, "DIRECTION");
        const sign = dir === "反轉" ? -2.55 : 2.55;
        compileInputExpr(blocks, b, "SPEED", 50);
        out.pushNumber(sign);
        out.u8(OP.MUL);
        out.u8(OP.MOTOR);
      } else if (op === "classroom5016_motorStop") {
        out.pushNumber(0);
        out.u8(OP.MOTOR);
      } else if (op === "classroom5016_brightness") {
        warnings.push("獨立執行模式暫不套用全域 RGB 亮度倍率，請直接調整 R/G/B 數值。");
      } else {
        errors.push(describeUnsupported(op));
      }

      cur = b.next;
    }
  }

  // Gather all "when green flag clicked" scripts that have at least one block attached
  const flagScripts = [];
  for (const target of targets || []) {
    const blocks = target.blocks || {};
    for (const b of Object.values(blocks)) {
      if (b?.opcode === "event_whenflagclicked" && b.next) {
        flagScripts.push({ targetName: target.name, blocks, startId: b.next });
      }
    }
  }

  if (flagScripts.length === 0) {
    return {
      ok: false,
      bytecode: new Uint8Array(0),
      payload: new Uint8Array(0),
      hexChunks: [],
      stats: { bytes: 0, maxBytes: VM_CODE_MAX, variables: 0, blocks: 0 },
      warnings,
      errors: ["找不到以「當綠旗被點擊」開頭的積木程式，請先放上「當綠旗被點擊」再連接電控板積木。"],
    };
  }

  if (flagScripts.length > 1) {
    warnings.push(`偵測到 ${flagScripts.length} 條「當綠旗被點擊」程式，獨立執行模式會依序執行（若前一條含「重複無限次」，後面的不會執行）。`);
  }

  for (const script of flagScripts) {
    compileStack(script.blocks, script.startId);
  }
  out.u8(OP.HALT);

  const bytecode = Uint8Array.from(out.bytes);
  if (bytecode.length > VM_CODE_MAX) {
    errors.push(`編譯後程式大小為 ${bytecode.length} 位元組，超出 5016B 離線空間上限（${VM_CODE_MAX} 位元組）。`);
  }

  if (errors.length > 0) {
    return {
      ok: false,
      bytecode,
      payload: new Uint8Array(0),
      hexChunks: [],
      stats: { bytes: bytecode.length, maxBytes: VM_CODE_MAX, variables: varMap.size, blocks: compiledBlocks },
      warnings,
      errors,
    };
  }

  const payload = buildStandalonePayload(bytecode, { autoRun });
  const hexChunks = chunkPayloadForSerial(payload);
  return {
    ok: true,
    bytecode,
    payload,
    hexChunks,
    stats: { bytes: bytecode.length, maxBytes: VM_CODE_MAX, variables: varMap.size, blocks: compiledBlocks },
    warnings,
    errors: [],
  };
}
