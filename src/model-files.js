import JSZip from "jszip";
const LIMIT = 128 * 1024 * 1024;
export function safePath(path) {
  if (
    typeof path !== "string" ||
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((p) => !p || p === "." || p === "..") ||
    /[?#:]/.test(path)
  )
    throw Error("模型檔案路徑不合法");
  return path;
}
// TF.js manifests may use a harmless leading ./; archive entries stay strict.
export function weightPath(path) {
  return safePath(
    typeof path === "string" ? path.replace(/^(\.\/)+/, "") : path,
  );
}
export function modelType(metadata) {
  const p = metadata.packageName || "";
  if (p.includes("image")) return "影像";
  if (p.includes("pose")) return "姿勢";
  if (p.includes("speech")) return "聲音";
  throw Error("不支援的模型類型，請匯出 Teachable Machine TensorFlow.js 模型");
}
export function labelsOf(metadata) {
  const labels = metadata.labels || metadata.wordLabels;
  if (
    !Array.isArray(labels) ||
    !labels.length ||
    labels.some((x) => typeof x !== "string" || !x.trim()) ||
    new Set(labels).size !== labels.length
  )
    throw Error("模型缺少有效且不重複的類別名稱");
  return labels;
}
export async function unzipModel(data) {
  const zip = await JSZip.loadAsync(data);
  let size = 0;
  const files = {};
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    safePath(entry.unsafeOriginalName || entry.name);
    size += entry._data?.uncompressedSize || 0;
    if (size > LIMIT) throw Error("模型超過 128 MB");
    files[entry.name] = await entry.async("uint8array");
  }
  const candidates = Object.keys(files).filter(
    (p) => p === "metadata.json" || p.endsWith("/metadata.json"),
  );
  if (candidates.length !== 1) throw Error("ZIP 必須包含一份 metadata.json");
  const root = candidates[0].slice(0, -13);
  const result = {};
  for (const [p, v] of Object.entries(files))
    if (p.startsWith(root)) result[p.slice(root.length)] = v;
  validateFiles(result);
  return result;
}
export function json(files, path) {
  if (!files[path]) throw Error(`缺少 ${path}`);
  try {
    return JSON.parse(new TextDecoder().decode(files[path]));
  } catch {
    throw Error(`${path} 格式錯誤`);
  }
}
export function validateFiles(files) {
  const metadata = json(files, "metadata.json");
  labelsOf(metadata);
  modelType(metadata);
  artifacts(files);
  return metadata;
}
export function artifacts(files, prefix = "") {
  const model = json(files, prefix + "model.json");
  const specs = [],
    parts = [];
  for (const g of model.weightsManifest || []) {
    if (!Array.isArray(g.paths) || !Array.isArray(g.weights))
      throw Error("模型權重清單格式錯誤");
    specs.push(...g.weights);
    for (const path of g.paths) {
      const key = prefix + weightPath(path);
      if (!files[key]) throw Error(`缺少模型權重 ${key}`);
      parts.push(files[key]);
    }
  }
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const p of parts) {
    bytes.set(p, offset);
    offset += p.byteLength;
  }
  if (!model.modelTopology) throw Error("模型結構遺失");
  return { ...model, weightSpecs: specs, weightData: bytes.buffer };
}
async function get(url, options = {}) {
  options.onProgress?.("正在下載模型" + (options.step || "") + "：" + new URL(url).pathname.split("/").pop());
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 60000);
  options.signal?.addEventListener("abort", abort, {once:true});
  if (options.signal?.aborted) abort();
  try {
  const r = await fetch(url, { signal: controller.signal });
  if (!r.ok) throw Error(`下載模型失敗（${r.status}）`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.byteLength > LIMIT) throw Error("模型檔案太大");
  return bytes;
  } finally { clearTimeout(timer); options.signal?.removeEventListener("abort", abort); }
}
// Run downloads side by side; the first failure (or the caller's cancel) stops the others.
async function together(options, start) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  try {
    const tasks = start({ ...options, signal: controller.signal });
    for (const task of tasks) task.catch(abort);
    const settled = await Promise.allSettled(tasks);
    // Report the original failure, not the aborts it caused in the other downloads.
    const failed = settled.find((r) => r.status === "rejected" && r.reason?.name !== "AbortError") ||
      settled.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
    return settled.map((r) => r.value);
  } finally {
    options.signal?.removeEventListener("abort", abort);
  }
}
export async function fetchGraph(base, prefix = "", options = {}, manifestName = "model.json") {
  const files = {};
  files[prefix + "model.json"] = await get(new URL(manifestName, base), options);
  const model = json(files, prefix + "model.json");
  let total = files[prefix + "model.json"].length;
  const paths = [...new Set((model.weightsManifest || []).flatMap((g) => g.paths).map(weightPath))];
  const parts = await together(options, (shared) =>
    paths.map((normalized, index) =>
      get(new URL(normalized, base), {
        ...shared,
        step: `（權重 ${index + 1}／${paths.length}）`,
      }),
    ),
  );
  for (const [index, bytes] of parts.entries()) {
    total += bytes.length;
    if (total > LIMIT) throw Error("模型超過 128 MB");
    files[prefix + paths[index]] = bytes;
  }
  return files;
}
export async function linkModel(link, options = {}) {
  let url;
  try {
    url = new URL(String(link).trim());
  } catch {
    throw Error("請貼上完整的模型共用連結");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "teachablemachine.withgoogle.com" ||
    !/^\/models\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
  )
    throw Error("請貼上 Teachable Machine 的 models 模型連結");
  url.pathname = url.pathname.replace(/\/?$/, "/");
  url.search = "";
  url.hash = "";
  const [files, metadata] = await together(options, (shared) => [
    fetchGraph(url, "", shared),
    get(new URL("metadata.json", url), shared),
  ]);
  files["metadata.json"] = metadata;
  validateFiles(files);
  return files;
}
export async function saveModelToProject(blob, model) {
  // Without a model the VM's archive is already final; re-zipping it only blocks the page.
  if (!model) return blob;
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  {
    zip.file(
      ".nknu/manifest.json",
      JSON.stringify({
        version: 1,
        type: model.type,
        labels: model.labels,
        name: model.name,
      }),
    );
    for (const [path, bytes] of Object.entries(model.files))
      // Float weights barely shrink; deflating megabytes of them freezes slow PCs.
      zip.file(".nknu/model/" + safePath(path), bytes, {
        compression: path.endsWith(".json") ? "DEFLATE" : "STORE",
      });
  }
  return zip.generateAsync({
    type: "blob",
    mimeType: "application/x.scratch.sb3",
    compression: "DEFLATE",
  });
}
export async function readProjectModel(input) {
  if (typeof input === "string" || input?.targets) return null;
  const data = input instanceof Blob ? await input.arrayBuffer() : input;
  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    return null;
  }
  const marker = zip.file(".nknu/manifest.json");
  if (!marker) return null;
  const m = JSON.parse(await marker.async("string"));
  if (m.version !== 1) throw Error("無法讀取這個版本的作品模型");
  const files = {};
  let size = 0;
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir || !path.startsWith(".nknu/model/")) continue;
    const key = safePath(path.slice(12));
    size += entry._data?.uncompressedSize || 0;
    if (size > LIMIT) throw Error("作品模型超過 128 MB");
    files[key] = await entry.async("uint8array");
  }
  validateFiles(files);
  return files;
}
export async function readProjectClassSelections(input) {
  let project = input;
  try {
    if (input instanceof Blob) input = await input.arrayBuffer();
    if (typeof input === "string") project = JSON.parse(input);
    else if (!input?.targets) {
      const zip = await JSZip.loadAsync(input);
      project = JSON.parse(await zip.file("project.json").async("string"));
    }
  } catch {
    return [];
  }
  const result = [];
  for (const target of project?.targets || [])
    for (const block of Object.values(target.blocks || {})) {
      if (block.opcode === "classroomAI_menu_classes") {
        const value = block.fields?.classes?.[0];
        if (typeof value === "string") result.push(value);
      }
    }
  return result;
}
