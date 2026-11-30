import tf from "@tensorflow/tfjs";
import JSZip from "jszip";
import fs from "node:fs/promises";
await fs.mkdir("test/fixtures", { recursive: true });
for (const kind of ["image", "pose", "speech"]) {
  const model = tf.sequential();
  if (kind === "image")
    model.add(tf.layers.globalAveragePooling2d({ inputShape: [224, 224, 3] }));
  else if (kind === "pose")
    model.add(
      tf.layers.dense({
        inputShape: [14739],
        units: 2,
        kernelInitializer: "zeros",
        biasInitializer: "zeros",
      }),
    );
  else
    model.add(tf.layers.globalAveragePooling2d({ inputShape: [43, 232, 1] }));
  model.add(
    tf.layers.dense({
      units: 2,
      activation: "softmax",
      kernelInitializer: "zeros",
      biasInitializer: "zeros",
    }),
  );
  const layer = model.layers.at(-1),
    shape = layer.getWeights()[0].shape;
  layer.setWeights([tf.zeros(shape), tf.tensor1d([Math.log(9), 0])]);
  const zip = new JSZip();
  await model.save(
    tf.io.withSaveHandler(async (a) => {
      zip.file(
        "model.json",
        JSON.stringify({
          modelTopology: a.modelTopology,
          weightsManifest: [{ paths: ["weights.bin"], weights: a.weightSpecs }],
        }),
      );
      zip.file("weights.bin", a.weightData);
      return {
        modelArtifactsInfo: {
          dateSaved: new Date(),
          modelTopologyType: "JSON",
        },
      };
    }),
  );
  zip.file(
    "metadata.json",
    JSON.stringify({
      packageName:
        kind === "speech"
          ? "@tensorflow-models/speech-commands"
          : `@teachablemachine/${kind}`,
      labels: ["塑膠", "紙類"],
      wordLabels: kind === "speech" ? ["塑膠", "紙類"] : undefined,
      modelName: "測試用固定分類器",
      imageSize: 224,
      modelSettings:
        kind === "pose"
          ? {
              posenet: {
                architecture: "MobileNetV1",
                outputStride: 16,
                inputResolution: 257,
                multiplier: 0.75,
              },
            }
          : undefined,
    }),
  );
  await fs.writeFile(
    `test/fixtures/${kind}.zip`,
    await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  );
  model.dispose();
}
