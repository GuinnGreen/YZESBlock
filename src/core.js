export class Cancelled extends Error {
  constructor() {
    super("操作已停止");
    this.name = "Cancelled";
  }
}
export function numeric(value, min = -Infinity, max = Infinity) {
  if (
    value === null ||
    value === undefined ||
    typeof value === "boolean" ||
    String(value).trim() === ""
  )
    throw Error("請輸入有效數字");
  const n = Number(value);
  if (!Number.isFinite(n)) throw Error("請輸入有效數字");
  return Math.min(max, Math.max(min, n));
}
export function sensor(value) {
  if (typeof value === "boolean") throw Error("無法取得有效讀值");
  try {
    return numeric(value);
  } catch {
    throw Error("無法取得有效讀值");
  }
}
export class SerialQueue {
  constructor() {
    this.tail = Promise.resolve();
    this.epoch = 0;
  }
  cancel() {
    this.epoch++;
  }
  run(task) {
    const e = this.epoch;
    const check = () => {
      if (e !== this.epoch) throw new Cancelled();
    };
    const p = this.tail.then(async () => {
      check();
      const result = await task(check);
      check();
      return result;
    });
    this.tail = p.catch(() => {});
    return p;
  }
}
export class AIState {
  constructor(onChange = () => {}) {
    this.queue = new SerialQueue();
    this.model = null;
    this.result = "";
    this.confidence = 0;
    this.scores = Object.create(null);
    this.lastUpdated = 0;
    this.inferenceMs = 0;
    this.recognizing = false;
    this.loadEpoch = 0;
    this.status = "尚未載入";
    this.onChange = onChange;
    this.beforeSwap = async () => {};
  }
  clearResult() {
    this.lastUpdated = 0;
    this.inferenceMs = 0;
    this.result = "";
    this.confidence = 0;
    this.scores = Object.create(null);
    this.onChange();
  }
  cancelLoad() {
    this.loadEpoch++;
    this.loadError = "";
    this.status = this.model ? "已取消載入，仍使用原模型" : "已取消載入";
    this.onChange();
  }
  async replace(loader) {
    const epoch = ++this.loadEpoch;
    this.loadError = "";
    this.status = "載入中";
    this.onChange();
    let next;
    try {
      next = await loader();
      if (epoch !== this.loadEpoch) {
        throw new Cancelled();
      }
      if (
        !next?.labels?.length ||
        new Set(next.labels).size !== next.labels.length ||
        next.labels.some((x) => typeof x !== "string" || !x.trim())
      ) {
        throw Error("模型缺少有效且不重複的類別名稱");
      }
      this.queue.cancel();
      await this.beforeSwap();
      const old = this.model;
      await this.queue.tail;
      if (epoch !== this.loadEpoch) {
        throw new Cancelled();
      }
      this.model = next;
      old?.dispose?.();
      this.clearResult();
      this.status = "已就緒，尚未辨識";
      this.onChange();
      return next;
    } catch (e) {
      if (next && next !== this.model) next.dispose?.();
      if (epoch === this.loadEpoch) {
        this.loadError = e.message || "未知錯誤";
        this.status = this.model ? "載入失敗，仍使用原模型" : "載入失敗";
        this.onChange();
      }
      throw e;
    }
  }
  classify() {
    return this.queue.run(async (check) => {
      if (!this.model) throw Error("請先載入模型");
      const model = this.model;
      const started = performance.now();
      this.recognizing = true;
      this.onChange();
      try {
        const predictions = await model.predict();
        check();
        if (model !== this.model) throw new Cancelled();
        const scores = Object.create(null);
        for (const p of predictions) {
          if (!model.labels.includes(p.className))
            throw Error("模型類別資料不一致");
          scores[p.className] =
            Math.round(numeric(p.probability, 0, 1) * 1000) / 10;
        }
        if (model.labels.some((x) => !Object.hasOwn(scores, x)))
          throw Error("辨識結果不完整");
        const winner = model.labels.reduce((a, b) =>
          scores[a] >= scores[b] ? a : b,
        );
        this.lastUpdated = Date.now();
        this.inferenceMs = performance.now() - started;
        this.result = winner;
        this.confidence = scores[winner];
        this.scores = scores;
        this.status = "已就緒";
        this.onChange();
      } catch (e) {
        check();
        this.clearResult();
        this.status = "辨識失敗";
        this.onChange();
        throw e;
      } finally {
        this.recognizing = false;
        this.onChange();
      }
    });
  }
  score(label) {
    if (!this.model?.labels.includes(label))
      throw Error("此類別不存在，請重新選擇");
    return this.scores[label] ?? 0;
  }
  stop() {
    this.queue.cancel();
    this.recognizing = false;
    if (this.model) this.status = "辨識已停止";
    this.onChange();
  }
  async reset() {
    this.loadEpoch++;
    this.stop();
    await this.queue.tail;
    this.model?.dispose?.();
    this.model = null;
    this.status = "尚未載入";
    this.clearResult();
  }
}
