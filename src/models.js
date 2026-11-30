import * as tf from "@tensorflow/tfjs";
import * as posenet from "@tensorflow-models/posenet";
import * as speech from "@tensorflow-models/speech-commands";
import {
  artifacts,
  validateFiles,
  modelType,
  labelsOf,
  fetchGraph,
} from "./model-files.js";
import { Cancelled } from "./core.js";
export { tf };

// Teachable Machine [-1, 1] center-square image capture without @teachablemachine/image dependency.
export function captureImageTensor(rasterElement, grayscale = false) {
  return tf.tidy(() => {
    const pixels = tf.browser.fromPixels(rasterElement);
    const size = Math.min(pixels.shape[0], pixels.shape[1]);
    const beginHeight = Math.floor((pixels.shape[0] - size) / 2);
    const beginWidth = Math.floor((pixels.shape[1] - size) / 2);
    let cropped = pixels.slice([beginHeight, beginWidth, 0], [size, size, 3]);
    if (grayscale) {
      const weights = tf.tensor1d([0.2989, 0.587, 0.114]);
      cropped = cropped
        .toFloat()
        .mul(weights)
        .sum(-1)
        .expandDims(-1);
    }
    return cropped.expandDims(0).toFloat().div(127).sub(1);
  });
}

// PoseNet feature extraction + classifier prediction without @teachablemachine/pose dependency.
function classifyPoseCanvas(classifier, backbone, canvas, labels) {
  const logits = tf.tidy(() => {
    const pixels = tf.browser.fromPixels(canvas);
    const { heatmapScores, offsets, displacementFwd, displacementBwd } =
      backbone.baseModel.predict(pixels);
    displacementFwd?.dispose?.();
    displacementBwd?.dispose?.();
    const features = tf.concat([heatmapScores, offsets], 2).reshape([1, -1]);
    return classifier.predict(features);
  });
  return logits.data().then(
    (values) => {
      logits.dispose();
      return labels.map((className, i) => ({ className, probability: values[i] }));
    },
    (err) => {
      logits.dispose();
      throw err;
    },
  );
}

const nextPaint = () =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function" || document.hidden)
      return setTimeout(resolve, 0);
    const fallback = setTimeout(resolve, 200);
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(fallback);
        resolve();
      }, 0),
    );
  });

export async function createModel(input, media, options = {}) {
  const files = { ...input },
    metadata = validateFiles(files),
    type = modelType(metadata),
    labels = labelsOf(metadata),
    a = artifacts(files);
  let classifier, backbone, recognizer;
  try {
    let predict,
      startAudio,
      stopAudio,
      warm,
      warmSize = 224;
    if (type === "聲音") {
      recognizer = speech.create("BROWSER_FFT", undefined, a, {
        ...metadata,
        wordLabels: labels,
      });
      await recognizer.ensureModelLoaded();
      classifier = recognizer.model;
      let waiter = null,
        startPromise = null,
        epoch = 0;
      const rejectWaiting = () => {
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.reject(new Cancelled());
          waiter = null;
        }
      };
      startAudio = () => {
        const current = ++epoch;
        startPromise = recognizer
          .listen(
            (r) => {
              if (current !== epoch || !waiter) return;
              const w = waiter;
              waiter = null;
              clearTimeout(w.timer);
              w.resolve(
                labels.map((className, i) => ({
                  className,
                  probability: r.scores[i],
                })),
              );
            },
            {
              probabilityThreshold: 0,
              invokeCallbackOnNoiseAndUnknown: true,
              overlapFactor: 0.5,
            },
          )
          .then(async () => {
            if (current !== epoch && recognizer.isListening())
              await recognizer.stopListening();
          });
        return startPromise;
      };
      stopAudio = async () => {
        epoch++;
        rejectWaiting();
        await startPromise?.catch(() => {});
        if (recognizer.isListening()) await recognizer.stopListening();
      };
      predict = () => {
        if (!media.mic || !recognizer.isListening())
          throw Error("請先開啟麥克風");
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            waiter = null;
            reject(Error("聲音辨識逾時，請檢查麥克風"));
          }, 10000);
          waiter = { resolve, reject, timer };
        });
      };
    } else {
      await nextPaint();
      classifier = await tf.loadLayersModel(tf.io.fromMemory(a));
      if (type === "影像") {
        predict = async () => {
          const frame = media.frame(224);
          const logits = tf.tidy(() =>
            classifier.predict(captureImageTensor(frame, metadata.grayscale)),
          );
          try {
            const values = await logits.data();
            return labels.map((className, i) => ({
              className,
              probability: values[i],
            }));
          } finally {
            logits.dispose();
          }
        };
        warm = async (canvas) => {
          const logits = tf.tidy(() =>
            classifier.predict(captureImageTensor(canvas, metadata.grayscale)),
          );
          try {
            await logits.data();
          } finally {
            logits.dispose();
          }
        };
      } else {
        const config = {
          architecture: "MobileNetV1",
          outputStride: 16,
          inputResolution: 257,
          multiplier: 0.75,
          quantBytes: 4,
          ...metadata.modelSettings?.posenet,
        };
        if (!files["backbone/model.json"]) {
          const common =
            config.architecture === "MobileNetV1" &&
            config.outputStride === 16 &&
            config.inputResolution === 257 &&
            config.multiplier === 0.75 &&
            config.quantBytes === 4;
          const mult = { 1: "100", 0.75: "075", 0.5: "050" }[config.multiplier];
          if (
            !mult ||
            !["MobileNetV1", "ResNet50"].includes(config.architecture) ||
            ![8, 16, 32].includes(config.outputStride) ||
            ![1, 2, 4].includes(config.quantBytes)
          )
            throw Error("不支援此姿勢模型設定");
          const format =
            config.quantBytes === 4 ? "float" : `quant${config.quantBytes}`;
          const base = typeof document !== "undefined" ? document.baseURI : "http://localhost/";
          const url = common
            ? new URL("./classroom-assets/posenet/", base)
            : new URL(
                `https://storage.googleapis.com/tfjs-models/savedmodel/posenet/${config.architecture === "MobileNetV1" ? `mobilenet/${format}/${mult}` : `resnet50/${format}`}/`,
              );
          Object.assign(
            files,
            await fetchGraph(
              url,
              "backbone/",
              options,
              common ? "model.json" : `model-stride${config.outputStride}.json`,
            ),
          );
        }
        const graph = artifacts(files, "backbone/");
        backbone = await posenet.load({
          ...config,
          modelUrl: { load: async () => graph },
        });
        predict = () =>
          classifyPoseCanvas(
            classifier,
            backbone,
            media.frame(config.inputResolution),
            labels,
          );
        warmSize = config.inputResolution;
        warm = (canvas) =>
          classifyPoseCanvas(classifier, backbone, canvas, labels);
      }
    }
    const shape = classifier.inputs?.[0]?.shape;
    if (
      type === "影像" &&
      (shape?.length !== 4 ||
        shape[1] !== 224 ||
        shape[2] !== 224 ||
        shape[3] !== 3)
    )
      throw Error("影像模型輸入格式不符");
    if (
      type === "姿勢" &&
      (shape?.length !== 2 ||
        shape[1] !==
          Math.ceil(
            (metadata.modelSettings?.posenet?.inputResolution || 257) /
              (metadata.modelSettings?.posenet?.outputStride || 16),
          ) **
            2 *
            51)
    )
      throw Error("姿勢模型輸入格式不符");
    const output = classifier.outputs?.[0]?.shape?.at(-1);
    if (output !== labels.length) throw Error("模型輸出數量與類別名稱不一致");
    const inputShape = classifier.inputs[0].shape.map((n, i) =>
      i === 0 ? 1 : n,
    );
    if (inputShape.some((n) => !Number.isInteger(n) || n <= 0))
      throw Error("模型輸入格式不支援");
    const x = tf.zeros(inputShape);
    let y;
    try {
      y = classifier.predict(x);
      const values = await y.data();
      if ([...values].some((n) => !Number.isFinite(n)))
        throw Error("模型驗證失敗");
    } finally {
      x.dispose();
      y?.dispose();
    }
    if (type !== "聲音" && typeof document !== "undefined") {
      options.onProgress?.("正在暖機辨識引擎，第一次需要多等一下");
      await nextPaint();
      if (options.signal?.aborted) throw new Cancelled();
      const blank = document.createElement("canvas");
      blank.width = blank.height = type === "影像" ? 224 : warmSize;
      blank.getContext("2d").fillRect(0, 0, blank.width, blank.height);
      try {
        await warm(blank);
      } catch {
        /* Warm-up is an optimisation only; real frames report real errors. */
      }
      if (options.signal?.aborted) throw new Cancelled();
    }
    let disposed = false;
    return {
      type,
      labels,
      name: metadata.modelName || `${type}模型`,
      files,
      predict,
      startAudio,
      stopAudio,
      dispose() {
        if (disposed) return;
        disposed = true;
        stopAudio?.().catch(() => {});
        backbone?.dispose();
        classifier?.dispose();
      },
    };
  } catch (e) {
    backbone?.dispose();
    classifier?.dispose();
    throw e;
  }
}
