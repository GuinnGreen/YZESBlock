import { numeric, sensor, SerialQueue, Cancelled } from "./core.js";
export async function bridge(path, params = {}, {timeout = 8000} = {}) {
  const url = new URL(path, "http://127.0.0.1:4444/");
  for (const [k, v] of Object.entries(params))
    url.searchParams.set(k, String(v));
  const controller = new AbortController();
  const timer = timeout ? setTimeout(() => controller.abort(), timeout) : null;
  try {
    const r = await fetch(url, { signal: controller.signal });
    if (!r.ok) throw Error(`橋接程式回應 ${r.status}`);
    return await r.text();
  } catch (e) {
    if (e.name === "AbortError") throw Error("控制板回應逾時");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
export const NOTES = Object.fromEntries(
  ["低音", "中音", "高音"].flatMap((octave, oi) =>
    ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"].map((n, i) => [
      octave + " " + n,
      Math.round(
        [130.8128, 146.8324, 164.8138, 174.6141, 195.9977, 220, 246.9417][i] *
          2 ** oi,
      ),
    ]),
  ),
);
export const NO_ECHO_CM = 999;
// Quno (Quanta 《游於智》 board): on-board parts and the pins students may use.
// D2/D4 are buttons wired to 5V when pressed: never drive them as outputs.
export const QUNO_BUTTON_PINS = { left: 2, right: 4 };
export const QUNO_RGB_PINS = { red: 10, green: 9, blue: 11 };
export const QUNO_BUZZER_PIN = 3;
export const QUNO_ULTRASONIC = { trig: 14, echo: 15 };
export const QUNO_OUTPUT_PINS = [5, 6, 7, 8, 12, 13, 16, 17, 18, 19];
export const QUNO_INPUT_PINS = QUNO_OUTPUT_PINS;
export const QUNO_ANALOG_PINS = [14, 15, 16, 17, 18, 19];
export const QUNO_PWM_PINS = [5, 6];
export const QUNO_SERVO_PINS = [5, 6, 7, 8, 12, 13];
// The ultrasonic module occasionally answers ~244 cm for a near object; treat it as no echo.
const QUNO_MAX_CM = 200;
function qunoPin(pin, allowed) {
  const n = Number(pin);
  if (!allowed.includes(n)) throw Error("這個腳位不能用在這個積木");
  return n;
}
export class Board {
  constructor(request = bridge) {
    this.request = request;
    this.queue = new SerialQueue();
    this.colours = Array.from({ length: 8 }, () => [0, 0, 0]);
    this.level = 100;
    this.mode = "physical";
    this.boardType = "5016B";
    this.onDisconnect = () => {};
    this.buzzerEpoch = 0;
    this.liveAt = 0;
  }
  async connected() {
    const s = (await this.request("IsConnectedWithMode")).trim();
    const live = ["1", "2", "3", "5"].includes(s);
    if (live) this.mode = s === "5" ? "simulator" : "physical";
    return live;
  }
  async send(cmd) {
    let result;
    try { result = (await this.request("GO", { Data: cmd })).trim(); }
    catch (e) { this.liveAt = 0; throw e; }
    if (!result || /^(ERR|失敗|ERROR)/i.test(result)) {
      this.liveAt = 0;
      throw Error("控制板讀取或執行失敗");
    }
    return result;
  }
  run(fn, emergency = false) {
    return this.queue.run(async (check) => {
      if (this.firmwareBlocked && !emergency) throw Error("控制板韌體尚未確認相容，請先完成連線檢查或更新。");
      // Back-to-back blocks share one status query for half a second; any failed command,
      // connection change or stop asks the bridge again.
      if (emergency || Date.now() - this.liveAt > 500) {
        this.liveAt = 0;
        if (!(await this.connected())) {
          this.onDisconnect();
          throw Error(this.boardType === "quno" ? "請先連接 Quno" : "請先連接 5016B");
        }
        this.liveAt = Date.now();
      }
      check();
      return fn(check);
    });
  }
  servo(angle) {
    const n = numeric(angle, 0, 180);
    return this.run(() => this.send(`S 21 6 ${Math.round(n)}`));
  }
  motor(direction, speed) {
    if (!["正轉", "反轉"].includes(direction)) throw Error("請選擇馬達方向");
    const v =
      Math.round(numeric(speed, 0, 100) * 2.55) *
      (direction === "反轉" ? -1 : 1);
    return this.run(() => this.send(`S 90 2 3 ${v}`));
  }
  async stop() {
    this.buzzerEpoch++;
    this.queue.cancel();
    const commands = this.boardType === "quno"
      ? [`S 31 ${QUNO_BUZZER_PIN} 0 0`, ...[QUNO_RGB_PINS.red, QUNO_RGB_PINS.green, QUNO_RGB_PINS.blue].map((p) => `S 13 ${p} 0`)]
      : ["S 90 2 3 0", "S 50 8"];
    return this.run(async () => {
      const results = [];
      for (const command of commands)
        try { await this.send(command); } catch(e) { results.push(e); }
      if (results.length) throw Error("部分停止指令失敗，請檢查控制板。");
    }, true);
  }
  tone(note) {
    if (!Object.hasOwn(NOTES, note)) throw Error("請選擇音符");
    this.buzzerEpoch++;
    return this.run(() => this.send(`S 47 8 ${NOTES[note]}`));
  }
  beep(note, seconds) {
    if (!Object.hasOwn(NOTES, note)) throw Error("請選擇音符");
    const duration = numeric(seconds, 0, 3600) * 1000;
    const token = ++this.buzzerEpoch,
      epoch = this.queue.epoch;
    // Only transport is serialized. Sensors and motors can run while a note plays.
    return this.run(() => this.send(`S 47 8 ${NOTES[note]}`)).then(async () => {
      const end = Date.now() + duration;
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, Math.min(50, end - Date.now())));
        if (epoch !== this.queue.epoch) throw new Cancelled();
      }
      if (epoch !== this.queue.epoch) throw new Cancelled();
      if (token === this.buzzerEpoch) await this.silence();
    });
  }
  silence() {
    this.buzzerEpoch++;
    return this.run(() => this.send("S 50 8"));
  }
  ledOneRGB(index, red, green, blue) {
    return this.ledRGB(red, green, blue, Math.round(numeric(index, 1, 8)));
  }
  ledRGB(red, green, blue, index = 0) {
    const colour =
      "#" +
      [red, green, blue]
        .map((v) =>
          Math.round(numeric(v, 0, 255))
            .toString(16)
            .padStart(2, "0"),
        )
        .join("");
    return this.led(index, colour);
  }
  led(index, colour) {
    // Colour reporters and variables may hand over a number or a short "#rgb" value.
    const hex = typeof colour === "number" && Number.isFinite(colour)
      ? "#" + (Math.round(colour) & 0xffffff).toString(16).padStart(6, "0")
      : String(colour).trim().replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3");
    if (!/^#[0-9a-f]{6}$/i.test(hex)) throw Error("請選擇有效顏色");
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const idx = index === 0 ? 0 : Math.round(numeric(index, 1, 8));
    return this.run(async (check) => {
      const next = this.colours.map((c, i) =>
        idx === 0 || i === idx - 1 ? rgb : c,
      );
      await this.paint(next, this.level, check);
      this.colours = next;
    });
  }
  async paint(colours, level, check) {
    const target = colours.map((c) => c.map((x) => Math.round((x * level) / 100)));
    try {
      const changed = target.filter((rgb, i) => !this.painted?.[i]?.every((v, j) => v === rgb[j]));
      if (changed.length > 1 && target.every((rgb) => rgb.join() === target[0].join())) {
        // Index -1 is the firmware's "all LEDs" (the original WS2812 block's 全部 option):
        // one command instead of eight when the whole strip becomes one colour.
        check();
        await this.send(`S 45 4 -1 8 ${target[0].join(" ")}`);
      } else
        for (let i = 0; i < 8; i++) {
          if (this.painted?.[i]?.every((v, j) => v === target[i][j])) continue;
          check();
          await this.send(`S 45 4 ${i} 8 ${target[i].join(" ")}`);
        }
      this.painted = target;
    } catch (e) { this.painted = null; throw e; }
  }
  brightness(value) {
    const level = numeric(value, 0, 100);
    return this.run(async (check) => {
      await this.paint(this.colours, level, check);
      this.level = level;
    });
  }
  matrix(bits) {
    // Projects saved with the old Scratch picker can contain five rows of five.
    if (/^[01]{25}$/.test(bits)) {
      bits = bits.match(/.{5}/g).map(row => row.padEnd(8, "0")).join("").padEnd(64, "0");
    }
    if (!/^[01]{64}$/.test(bits)) throw Error("矩陣圖案需要 64 個點");
    const hex = bits
      .match(/.{8}/g)
      .map((x) => parseInt(x, 2).toString(16).padStart(2, "0"))
      .join("");
    return this.run(() => this.send(`S 44 12 10 11 0 1 ${hex}`));
  }
  oled(row, text) {
    const r = Math.round(numeric(row, 1, 4));
    const value = String(text).replace(/[\r\n\x00-\x1f]/g, " ");
    if (/[^\x20-\x7e]/.test(value)) {
      // Chinese (or any non-ASCII text) is drawn on the computer and sent as a 16-pixel-high
      // picture; that needs the YZES firmware (capability 60).
      if (!this.oledBitmap || !this.renderText)
        throw Error("這片電控板的韌體只支援英文、數字及符號的字型；要顯示中文，請老師從教師工具更新電控板韌體。");
      const { pages, clipped } = this.renderText(value);
      if (clipped) this.onNotice?.("OLED 一列放不下這段文字（中文最多 8 個字），超出的部分沒有顯示。");
      // A Chinese line is two text rows tall: row 1 or 2 uses the upper half, 3 or 4 the lower.
      const top = r <= 2 ? 0 : 2;
      return this.run(async (check) => {
        for (let p = 0; p < 2; p++)
          for (let x = 0; x < 128; x += 64) {
            check();
            const hex = Array.from(pages[p].subarray(x, x + 64), (v) => v.toString(16).padStart(2, "0")).join("");
            await this.send(`S 60 ${x} ${top + p} 0x3C ${hex}`);
          }
      });
    }
    if (value.length > 21) this.onNotice?.("OLED 每列最多 21 個字，這次只顯示前 21 個字。請縮短文字。");
    // Pad to the full row so writing also erases the old text: two commands instead of four,
    // and the row never blinks empty in between.
    const line = value.slice(0, 21).padEnd(21);
    return this.run(async (check) => {
      // Official OLED documentation: 4 rows x 21 columns, at most 16 chars per command.
      // Only the selected row is touched; never clear or wrap into another row.
      for (const [column, content] of [
        [1, line.slice(0, 16)],
        [17, line.slice(16)],
      ]) {
        check();
        await this.send(`S 54 ${r} ${column} 0x3C ${content}`);
      }
    });
  }
  clearOLED() {
    return this.run(() => this.send("S 55 1 0x3C"));
  }
  qunoButton(side) {
    if (!Object.hasOwn(QUNO_BUTTON_PINS, side)) throw Error("請選擇按鈕");
    return this.run(async () => {
      const n = sensor(await this.send(`G 12 ${QUNO_BUTTON_PINS[side]} 1`));
      if (n !== 0 && n !== 1) throw Error("無法取得有效讀值");
      return n === 1;
    });
  }
  qunoRGB(red, green, blue) {
    const v = [red, green, blue].map((x) => Math.round(numeric(x, 0, 255)));
    return this.run(async (check) => {
      for (const [pin, value] of [[QUNO_RGB_PINS.red, v[0]], [QUNO_RGB_PINS.green, v[1]], [QUNO_RGB_PINS.blue, v[2]]]) {
        check();
        await this.send(`S 13 ${pin} ${value}`);
      }
    });
  }
  qunoTone(note) {
    if (!Object.hasOwn(NOTES, note)) throw Error("請選擇音符");
    this.buzzerEpoch++;
    return this.run(() => this.send(`S 47 ${QUNO_BUZZER_PIN} ${NOTES[note]}`));
  }
  qunoBeep(note, seconds) {
    if (!Object.hasOwn(NOTES, note)) throw Error("請選擇音符");
    const duration = numeric(seconds, 0, 3600) * 1000;
    const token = ++this.buzzerEpoch,
      epoch = this.queue.epoch;
    return this.run(() => this.send(`S 47 ${QUNO_BUZZER_PIN} ${NOTES[note]}`)).then(async () => {
      const end = Date.now() + duration;
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, Math.min(50, end - Date.now())));
        if (epoch !== this.queue.epoch) throw new Cancelled();
      }
      if (epoch !== this.queue.epoch) throw new Cancelled();
      if (token === this.buzzerEpoch) await this.qunoSilence();
    });
  }
  qunoSilence() {
    this.buzzerEpoch++;
    // noTone leaves the pin low; S 50 would drive it high.
    return this.run(() => this.send(`S 31 ${QUNO_BUZZER_PIN} 0 0`));
  }
  qunoDistance() {
    return this.run(async () => {
      const n = sensor(await this.send(`G 91 ${QUNO_ULTRASONIC.trig} ${QUNO_ULTRASONIC.echo}`));
      return n <= 0 || n >= QUNO_MAX_CM ? NO_ECHO_CM : n;
    });
  }
  qunoServo(pin, angle) {
    const p = qunoPin(pin, QUNO_SERVO_PINS);
    const n = numeric(angle, 0, 180);
    return this.run(() => this.send(`S 21 ${p} ${Math.round(n)}`));
  }
  qunoPinWrite(pin, level) {
    const p = qunoPin(pin, QUNO_OUTPUT_PINS);
    return this.run(() => this.send(`S 11 ${p} ${Number(level) ? 1 : 0}`));
  }
  qunoPinRead(pin) {
    const p = qunoPin(pin, QUNO_INPUT_PINS);
    return this.run(async () => {
      const n = sensor(await this.send(`G 12 ${p} 1`));
      if (n !== 0 && n !== 1) throw Error("無法取得有效讀值");
      return n === 1;
    });
  }
  qunoAnalogRead(pin) {
    const p = qunoPin(pin, QUNO_ANALOG_PINS);
    return this.run(async () => {
      const n = sensor(await this.send(`G 14 ${p}`));
      if (n < 0 || n > 1023) throw Error("無法取得有效讀值");
      return n;
    });
  }
  qunoPwmWrite(pin, value) {
    const p = qunoPin(pin, QUNO_PWM_PINS);
    const n = Math.round(numeric(value, 0, 255));
    return this.run(() => this.send(`S 13 ${p} ${n}`));
  }
  read(kind) {
    const commands = {
      distance: "G 91 16 17",
      temperature: "G 25 5 T",
      humidity: "G 25 5 H",
      light: "G 26",
      x: "G 14 14",
      y: "G 14 15",
      joystickPressed: "G 12 7 0",
      hall: "G 14 20",
    };
    if (!commands[kind]) throw Error("未知感測器");
    return this.run(async () => {
      const n = sensor(await this.send(commands[kind]));
      if (kind === "joystickPressed") {
        if (n !== 0 && n !== 1) throw Error("無法取得有效讀值");
        return n === 1;
      }
      // The firmware answers 0 when no echo comes back (nothing in range). That is a normal
      // situation, not a fault: report "very far" so a forever loop keeps running and
      // "distance < 10" stays false.
      if (kind === "distance" && n <= 0) return NO_ECHO_CM;
      if (
        (kind === "humidity" && (n < 0 || n > 100)) ||
        (["x", "y", "hall"].includes(kind) && (n < 0 || n > 1023)) ||
        (kind === "light" && n < 0) ||
        (kind === "temperature" && (n === -999 || n === -127))
      )
        throw Error("無法取得有效讀值");
      return n;
    });
  }
}
