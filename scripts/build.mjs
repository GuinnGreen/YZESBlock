import { addBoardMatrixField } from "./board-matrix-field.mjs";
import { buildMascots } from "./mascots.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { build } from "esbuild";

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const md5 = (buf) => crypto.createHash("md5").update(buf).digest("hex");

const release = JSON.parse(await fs.readFile("package.json", "utf8"));
const builtAt = new Date().toISOString();
const out = path.resolve("dist");
const scratchDist = path.resolve("node_modules/scratch-gui/dist");

await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });

// 1. Copy official open-source Scratch 3 static assets (blocks-media, sprite/backdrop/sound libraries)
for (const sub of ["static", "chunks", "libraries"]) {
  await fs.cp(path.join(scratchDist, sub), path.join(out, sub), {
    recursive: true,
  });
}
for (const workerFile of [
  "extension-worker.js",
  "extension-worker.js.LICENSE.txt",
]) {
  await fs.copyFile(
    path.join(scratchDist, workerFile),
    path.join(out, workerFile),
  );
}

// scratch-gui embeds scratch-storage, whose asset-download worker is a separate file that the
// scratch-gui package does not ship. Without it every library costume/sound fetch has no worker.
const scratchGuiSource = await fs.readFile(
  path.join(scratchDist, "scratch-gui.js"),
  "utf8",
);
const fetchWorkerMatches = [
  ...new Set(
    [...scratchGuiSource.matchAll(/chunks\/(fetch-worker\.[0-9a-f]+\.js)/g)].map(
      (m) => m[1],
    ),
  ),
];
if (fetchWorkerMatches.length !== 1)
  throw Error("Expected exactly one fetch-worker chunk reference in scratch-gui");
const fetchWorkerName = fetchWorkerMatches[0];
await fs.copyFile(
  path.resolve("node_modules/scratch-storage/dist/web/chunks", fetchWorkerName),
  path.join(out, "chunks", fetchWorkerName),
);

// 2. Copy YZESBlock classroom assets & PoseNet offline weights & 5016B firmware
await fs.mkdir(path.join(out, "classroom-assets"), { recursive: true });
for (const assetName of ["yzes-logo.gif", "yzes-app-icon.png"]) {
  await fs.copyFile(
    path.join("src/assets", assetName),
    path.join(out, "classroom-assets", assetName),
  );
}
await fs.cp("vendor/posenet", path.join(out, "classroom-assets/posenet"), {
  recursive: true,
});

const firmwareHex = await fs.readFile("firmware/YZES5016B.hex", "utf8");
const firmwareSha256 = sha256(Buffer.from(firmwareHex, "utf8"));
await fs.mkdir(path.join(out, "firmware"), { recursive: true });
await fs.writeFile(path.join(out, "firmware/YZES5016B.hex"), firmwareHex);

// 3. Build default YZESBlock project (pistachio stage + two animated running school mascots)
const schoolLogo = await fs.readFile("src/assets/yzes-logo.gif");
const stageSVG = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="480" height="360" viewBox="0 0 480 360">
<rect x="0" y="0" width="480" height="360" fill="#E7F0DF"/>
<image x="48" y="29" width="54" height="54" xlink:href="data:image/gif;base64,${schoolLogo.toString("base64")}"/>
<g font-family="Arial, Microsoft JhengHei, PingFang TC, sans-serif" fill="#40594D" text-anchor="middle">
<text x="280" y="60" font-size="31" font-weight="700">YZESBlock</text>
<text x="240" y="326" font-size="14" letter-spacing="2">台南市 億載國小 資訊團隊</text>
</g></svg>`;
const stageId = md5(stageSVG);
const mascots = await buildMascots();

const defaultProject = {
  targets: [
    {
      isStage: true,
      name: "Stage",
      variables: {},
      lists: {},
      broadcasts: {},
      blocks: {},
      comments: {},
      currentCostume: 0,
      costumes: [
        {
          assetId: stageId,
          name: "YZESBlock",
          md5ext: `${stageId}.svg`,
          dataFormat: "svg",
          rotationCenterX: 240,
          rotationCenterY: 180,
        },
      ],
      sounds: [],
      volume: 100,
      layerOrder: 0,
      tempo: 60,
      videoTransparency: 50,
      videoState: "off",
      textToSpeechLanguage: null,
    },
    ...mascots.targets.map((t, idx) => ({ ...t, layerOrder: idx + 1 })),
  ],
  monitors: [],
  extensions: [],
  meta: {
    semver: "3.0.0",
    vm: "5.0.300",
    agent: `YZESBlock/${release.version}`,
  },
};

const defaultBundle = {
  project: defaultProject,
  assets: [{ id: stageId, svg: stageSVG }, ...mascots.assets],
};

// scratch-storage is pre-bundled with an absolute worker path ("/chunks/..."), which breaks on any
// site served from a sub-path such as https://user.github.io/YZESBlock/. Make it page-relative.
const relativeWorkerPath = {
  name: "relative-fetch-worker-path",
  setup(b) {
    b.onLoad({ filter: /scratch-gui[\\/]dist[\\/]scratch-gui\.js$/ }, async (args) => {
      const source = await fs.readFile(args.path, "utf8");
      const pattern = /(__nested_webpack_require_\d+__\.p=)"\/"/g;
      const count = [...source.matchAll(pattern)].length;
      if (count !== 1)
        throw Error(`Expected one absolute worker publicPath in scratch-gui, found ${count}`);
      return { contents: addBoardMatrixField(source).replace(pattern, '$1"./"'), loader: "js" };
    });
  },
};

// 4. Bundle application with esbuild (zero NKNUBLOCK code)
await build({
  entryPoints: ["src/main.js"],
  bundle: true,
  plugins: [relativeWorkerPath],
  define: {
    __YZES_VERSION__: JSON.stringify(release.version),
    __YZES_BUILD__: JSON.stringify(builtAt),
    __YZES_FIRMWARE_HEX__: JSON.stringify(firmwareHex),
    __YZES_FIRMWARE_SHA256__: JSON.stringify(firmwareSha256),
    __YZES_DEFAULT_PROJECT__: JSON.stringify(defaultBundle),
    "process.env.NODE_ENV": JSON.stringify("production"),
    global: "globalThis",
  },
  minify: true,
  format: "iife",
  target: ["chrome109", "edge109", "safari16"],
  outfile: path.join(out, "yzesblock.js"),
  legalComments: "linked",
  sourcemap: true,
  alias: {
    util: path.resolve("scripts/browser-node-shim.js"),
    fs: path.resolve("scripts/browser-node-shim.js"),
    seedrandom: path.resolve("scripts/browser-node-shim.js"),
  },
});

// 5. Generate index.html & PWA manifest.webmanifest & offline Service Worker (sw.js)
// An older service worker can still control the first visit after deployment.
async function fingerprintBundle(extension) {
  const filename = `yzesblock.${extension}`;
  const digest = sha256(await fs.readFile(path.join(out, filename))).slice(0, 16);
  const versioned = `yzesblock.${digest}.${extension}`;
  await fs.rename(path.join(out, filename), path.join(out, versioned));
  return versioned;
}
const [scriptFile, styleFile] = await Promise.all(["js", "css"].map(fingerprintBundle));

const indexHtml = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#BCD3BA">
  <meta name="description" content="YZESBlock — 台南市億載國小 5016B 電控板與 Teachable Machine AI 積木創作環境">
  <title>YZESBlock · 台南市 億載國小 資訊團隊</title>
  <link rel="icon" href="classroom-assets/yzes-logo.gif" type="image/gif">
  <link rel="apple-touch-icon" href="classroom-assets/yzes-app-icon.png">
  <link rel="manifest" href="manifest.webmanifest">
  <link rel="stylesheet" href="${styleFile}">
</head>
<body class="nknu-custom yzes-pure">
  <div id="app"></div>
  <script src="${scriptFile}"></script>
</body>
</html>
`;
await fs.writeFile(path.join(out, "index.html"), indexHtml);

const webManifest = {
  name: "YZESBlock · 億載國小 AI 電控積木",
  short_name: "YZESBlock",
  description: "免安裝支援 5016B 電控板 Web Serial 連線、中文 OLED 與 Teachable Machine AI 推論",
  lang: "zh-Hant",
  start_url: "./?locale=zh-tw",
  scope: "./",
  display: "standalone",
  background_color: "#FCFBF4",
  theme_color: "#BCD3BA",
  icons: [
    {
      src: "classroom-assets/yzes-app-icon.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any maskable",
    },
  ],
};
await fs.writeFile(
  path.join(out, "manifest.webmanifest"),
  JSON.stringify(webManifest, null, 2),
);

const cacheVersion = `yzesblock-v${release.version}-${sha256(scriptFile + styleFile).slice(0, 16)}`;
const precacheList = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  `./${scriptFile}`,
  `./${styleFile}`,
  "./extension-worker.js",
  `./chunks/${fetchWorkerName}`,
  "./classroom-assets/yzes-logo.gif",
  "./classroom-assets/yzes-app-icon.png",
  "./classroom-assets/posenet/model.json",
  "./classroom-assets/posenet/group1-shard1of2.bin",
  "./classroom-assets/posenet/group1-shard2of2.bin",
  "./firmware/YZES5016B.hex",
];

const serviceWorkerCode = `const CACHE_NAME = ${JSON.stringify(cacheVersion)};
const PRECACHE = ${JSON.stringify(precacheList)};

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE.map(path => new Request(path, { cache: "reload" })))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k.startsWith("yzesblock-")).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests fall back to cached index.html when offline
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(new URL("./index.html?build=" + CACHE_NAME, self.registration.scope), { cache: "no-cache" }).then((res) => {
        if (!res.ok) return res;
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put("./index.html", clone));
        return res;
      }).catch(() => caches.match("./index.html"))
    );
    return;
  }

  // Cache-first for immutable assets, chunks, blocks-media, PoseNet weights, and firmware
  event.respondWith(
    caches.match(req, { ignoreSearch: url.pathname.endsWith("index.html") }).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, clone));
        }
        return res;
      });
    })
  );
});
`;
await fs.writeFile(path.join(out, "sw.js"), serviceWorkerCode);

// 6. Write build integrity manifest
const coreFiles = [
  "index.html",
  "manifest.webmanifest",
  "sw.js",
  scriptFile,
  styleFile,
  "extension-worker.js",
  "firmware/YZES5016B.hex",
  "classroom-assets/yzes-logo.gif",
  "classroom-assets/posenet/model.json",
];
const manifest = {
  name: release.name,
  version: release.version,
  builtAt,
  architecture: "pure-scratch3-webserial-pwa",
  firmwareSha256,
  files: {},
};
for (const rel of coreFiles) {
  manifest.files[rel] = sha256(await fs.readFile(path.join(out, rel)));
}
await fs.writeFile(
  path.join(out, "manifest.json"),
  JSON.stringify(manifest, null, 2),
);
await fs.writeFile(path.join(out, ".nojekyll"), "");

console.log(
  `Built YZESBlock ${release.version} (100% pure open-source PWA in dist/, cache=${cacheVersion}).`,
);
