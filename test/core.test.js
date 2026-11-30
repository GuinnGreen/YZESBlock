import test from "node:test";
import assert from "node:assert/strict";
import {
  SerialQueue,
  Cancelled,
  numeric,
  sensor,
  AIState,
} from "../src/core.js";
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
test("invalid inputs never become zero; valid zero retained", () => {
  assert.equal(numeric(200, 0, 180), 180);
  assert.equal(numeric(-2, 0, 100), 0);
  for (const x of ["", null, "ERR", "Infinity"])
    assert.throws(() => numeric(x, 0, 100));
  assert.equal(sensor("0"), 0);
  assert.throws(() => sensor("ERR"));
});
test("queue stop drops waiting tasks and invalidates active response", async () => {
  const q = new SerialQueue();
  const d = deferred();
  let count = 0;
  const p = q.run(async () => {
    count++;
    await d.promise;
    return 5;
  });
  const p2 = q.run(() => ++count);
  const checks = [assert.rejects(p, Cancelled), assert.rejects(p2, Cancelled)];
  await Promise.resolve();
  q.cancel();
  d.resolve();
  await Promise.all(checks);
  assert.equal(count, 1);
  assert.equal(await q.run(() => 7), 7);
});
test("failed replacement preserves model; stop discards late predictions", async () => {
  const ai = new AIState();
  const old = {
    labels: ["塑膠"],
    predict: async () => [{ className: "塑膠", probability: 0.9264 }],
    dispose() {},
  };
  await ai.replace(async () => old);
  await ai.classify();
  assert.equal(ai.result, "塑膠");
  assert.equal(ai.confidence, 92.6);
  assert.throws(() => ai.score("不存在"));
  await assert.rejects(
    ai.replace(async () => {
      throw Error("bad zip");
    }),
  );
  assert.equal(ai.model, old);
  const d = deferred();
  old.predict = () => d.promise;
  const p = ai.classify();
  const rejected = assert.rejects(p, Cancelled);
  await Promise.resolve();
  ai.stop();
  d.resolve([{ className: "塑膠", probability: 1 }]);
  await rejected;
  assert.equal(ai.confidence, 92.6);
});
test("newest model load wins even if earlier load completes late", async () => {
  const ai = new AIState();
  const d = deferred();
  let disposed = false;
  const p = ai.replace(() => d.promise);
  const rejected = assert.rejects(p, Cancelled);
  await ai.replace(async () => ({ labels: ["new"], dispose() {} }));
  d.resolve({
    labels: ["old"],
    dispose() {
      disposed = true;
    },
  });
  await rejected;
  assert.equal(ai.model.labels[0], "new");
  assert.equal(disposed, true);
});
