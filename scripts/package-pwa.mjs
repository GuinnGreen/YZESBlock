import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import JSZip from "jszip";

const release = JSON.parse(await fs.readFile("package.json", "utf8"));
const distRoot = path.resolve("dist");
const zip = new JSZip();

async function addDir(dir, prefix = "") {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.endsWith(".zip") || entry.name.endsWith(".sha256") || entry.name === ".DS_Store") {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await addDir(full, rel);
    } else if (entry.isFile()) {
      zip.file(rel, await fs.readFile(full));
    }
  }
}

await addDir(distRoot);
const filename = `YZESBlock-PWA-${release.version}.zip`;
const outPath = path.join(distRoot, filename);
const bytes = await zip.generateAsync({
  type: "nodebuffer",
  compression: "DEFLATE",
  compressionOptions: { level: 6 },
});
await fs.writeFile(outPath, bytes);
const digest = crypto.createHash("sha256").update(bytes).digest("hex");
await fs.writeFile(`${outPath}.sha256`, `${digest}  ${filename}\n`);
console.log(`Packaged ${filename} (${bytes.length} bytes, sha256=${digest}).`);
