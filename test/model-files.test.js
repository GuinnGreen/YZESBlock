import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import {
  unzipModel,
  artifacts,
  readProjectModel,
  saveModelToProject,
} from "../src/model-files.js";
const bytes = (x) => new TextEncoder().encode(JSON.stringify(x));
function files() {
  return {
    "model.json": bytes({
      modelTopology: {},
      weightsManifest: [{ paths: ["part1.bin", "part2.bin"], weights: [] }],
    }),
    "metadata.json": bytes({
      packageName: "@teachablemachine/image",
      labels: ["塑膠", "紙類"],
    }),
    "part1.bin": new Uint8Array([1, 2]),
    "part2.bin": new Uint8Array([3, 4]),
  };
}
test("nested ZIP preserves multiple weight shards and Chinese classes", async () => {
  const z = new JSZip();
  for (const [p, v] of Object.entries(files())) z.file("export/" + p, v);
  const f = await unzipModel(await z.generateAsync({ type: "uint8array" }));
  assert.deepEqual([...new Uint8Array(artifacts(f).weightData)], [1, 2, 3, 4]);
});
test("reject metadata-less, missing weights and path traversal archives", async () => {
  const f = files();
  delete f["part2.bin"];
  assert.throws(() => artifacts(f), /權重/);
  const z = new JSZip();
  z.file("../metadata.json", f["metadata.json"]);
  await assert.rejects(
    unzipModel(await z.generateAsync({ type: "uint8array" })),
    /路徑/,
  );
});
test("sb3 round trip includes model assets and leaves project JSON intact", async () => {
  const z = new JSZip();
  z.file("project.json", '{"targets":[]}');
  const source = new Blob([await z.generateAsync({ type: "uint8array" })]);
  const model = {
    type: "影像",
    labels: ["塑膠", "紙類"],
    name: "回收",
    files: files(),
  };
  const saved = await saveModelToProject(source, model);
  const restored = await readProjectModel(saved);
  assert.deepEqual(restored, model.files);
  const final = await JSZip.loadAsync(await saved.arrayBuffer());
  assert.equal(
    await final.file("project.json").async("string"),
    '{"targets":[]}',
  );
});
test("missing class selection is recovered before Blockly renders an old project", async () => {
  const { readProjectClassSelections } = await import("../src/model-files.js");
  const z = new JSZip();
  z.file(
    "project.json",
    JSON.stringify({
      targets: [
        {
          blocks: {
            menu: {
              opcode: "classroomAI_menu_classes",
              fields: { classes: ["舊類別", null] },
            },
          },
        },
      ],
    }),
  );
  assert.deepEqual(
    await readProjectClassSelections(
      await z.generateAsync({ type: "uint8array" }),
    ),
    ["舊類別"],
  );
});

test("official TM ./ weight paths work in ZIP and still reject traversal", async () => {
  const { weightPath } = await import("../src/model-files.js");
  const f = files();
  const model = JSON.parse(new TextDecoder().decode(f["model.json"]));
  model.weightsManifest[0].paths = ["./part1.bin", "./part2.bin"];
  f["model.json"] = bytes(model);
  const z = new JSZip();
  for (const [p, v] of Object.entries(f)) z.file(p, v);
  const loaded = await unzipModel(
    await z.generateAsync({ type: "uint8array" }),
  );
  assert.deepEqual(
    [...new Uint8Array(artifacts(loaded).weightData)],
    [1, 2, 3, 4],
  );
  for (const path of [
    "./../secret.bin",
    "/secret.bin",
    "https://example.com/a",
    "x/../a",
  ])
    assert.throws(() => weightPath(path), /路徑/);
});
