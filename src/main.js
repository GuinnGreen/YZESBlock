import React from "react";
import ReactDOM from "react-dom";
import ScratchGUI from "scratch-gui";
import { applyBlockTheme } from "./theme.js";
import "./style.css";
import { AIState, Cancelled } from "./core.js";
import { Board } from "./board.js";
import { Media } from "./media.js";
import { createModel } from "./models.js";
import {
  linkModel,
  unzipModel,
  saveModelToProject,
  readProjectModel,
  readProjectClassSelections,
} from "./model-files.js";
import { extensions, labelHardwareXML, labelAIXML, labelQunoXML, filterBoardCategories, projectBoardNotice } from "./extensions.js";
import { buildUI } from "./ui.js";
import { defaultBoardForPort } from "./firmware.js";
import { renderLine } from "./oled-text.js";
import { createSerialTransport } from "./transport/serial-transport.js";
import { SimulatorTransport } from "./simulator/simulator-transport.js";
import { BoardSession } from "./transport/board-session.js";
import { migrateProjectInput } from "./migrator.js";
import {
  compileStandaloneTargets,
  extractTargetsFromVM,
} from "./standalone-compiler.js";

// Ensure Traditional Chinese locale by default before AppStateHOC inspects window.location.search
if (
  typeof window !== "undefined" &&
  !window.location.search.includes("locale=") &&
  !window.location.search.includes("lang=")
) {
  const sep = window.location.search ? "&" : "?";
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}${sep}locale=zh-tw${window.location.hash}`,
  );
}

const serialTransport = createSerialTransport();
const simulatorTransport = new SimulatorTransport();
const session = new BoardSession({
  serialTransport,
  simulatorTransport,
  firmwareHex: __YZES_FIRMWARE_HEX__,
  firmwareSha256: __YZES_FIRMWARE_SHA256__,
});

const app = {
  version: __YZES_VERSION__,
  builtAt: __YZES_BUILD__,
  classHistory: new Set(),
  session,
  simulator: simulatorTransport,
  board: new Board(session.request),
  media: null,
  vm: null,
  blocks: null,
  ui: null,
  oledBitmapCapable: false,
  standaloneVmCapable: false,
  flashing: false,
  detecting: false,
};

app.ai = new AIState(() => app.ui?.update());
app.board.firmwareBlocked = true;
app.board.renderText = renderLine;

const BOARD_KEY = "yzesblock.boardType";
const BOARD_LABEL = { "5016B": "5016B", quno: "Quno" };
const storedBoard = () => {
  try { return localStorage.getItem(BOARD_KEY) === "quno" ? "quno" : "5016B"; } catch { return "5016B"; }
};
app.board.boardType = storedBoard();
app.boardLabel = () => BOARD_LABEL[app.board.boardType] || "5016B";
// Switch the toolbox to the connected board's blocks and remember it for the next visit.
// The simulator is always 5016B and is not remembered: a Quno classroom keeps its Quno blocks.
app.setBoardType = (type, { remember = true } = {}) => {
  const next = type === "quno" ? "quno" : "5016B";
  if (remember) try { localStorage.setItem(BOARD_KEY, next); } catch {}
  if (app.board.boardType === next) return;
  app.board.boardType = next;
  app.vm?.extensionManager?.refreshBlocks?.();
  app.ui?.update();
};
Object.defineProperty(app.board, "oledBitmap", {
  get: () => app.session.mode === "simulator" || app.oledBitmapCapable,
});

let lastMessage = "",
  lastAt = 0,
  toastTimer;

app.notify = (message) => {
  if (/^請先連接 ?(5016B|Quno|電控板)$/.test(message)) {
    if (app.connectionNotice && Date.now() - app.connectionNotice < 10000) return;
    app.connectionNotice = Date.now();
    message = message + "：點選右上角「電控板」狀態按鈕可連接 USB 電控板或開啟內建模擬器";
  }
  if (message === lastMessage && Date.now() - lastAt < 3000) return;
  lastMessage = message;
  lastAt = Date.now();
  let toast = document.getElementById("nknu-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "nknu-toast";
    toast.setAttribute("role", "alert");
    document.body.append(toast);
  }
  app.lastError = message;
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.remove(), 6000);
};
app.board.onNotice = (m) => app.notify(m);

session.onStateChange = ({ mode, reason }) => {
  if (mode !== "simulator") {
    app.ui?.simulator?.hide?.();
  }
  if (mode === "disconnected") {
    app.oledBitmapCapable = false;
    app.standaloneVmCapable = false;
    app.board.firmwareBlocked = true;
    app.board.painted = null;
    app.board.liveAt = 0;
    app.board.queue.cancel();
    if (reason === "unplugged") {
      app.notify("USB 電控板已中斷連線");
      for (const thread of app.hardwareThreads || []) {
        if (app.vm?.runtime.threads.includes(thread)) {
          app.vm.runtime._stopThread(thread);
        }
      }
      app.hardwareThreads?.clear();
    }
  }
  app.ui?.update();
};

app.connectUSB = async ({ allowPrompt = true } = {}) => {
  if (app.detecting || app.flashing) throw Error("正在處理電控板連線或燒錄，請稍候。");
  app.detecting = true;
  try {
    app.vm?.stopAll();
    const res = await session.autoConnect({ allowPrompt });
    if (res.connected) {
      app.oledBitmapCapable = !!res.info?.oledBitmap;
      app.standaloneVmCapable = !!res.info?.standaloneVm;
      app.board.firmwareBlocked = false;
      app.board.mode = "physical";
      app.setBoardType(res.info?.board);
      app.ui?.update();
      app.notify(
        `已連接 ${app.boardLabel()}（${res.port}）` +
          (app.oledBitmapCapable ? "，支援繁體中文 OLED" : ""),
      );
    }
    return res;
  } finally {
    app.detecting = false;
    app.ui?.update();
  }
};

app.selectNewUSBPort = async () => {
  const picked = await session.promptUserForPort();
  app.vm?.stopAll();
  await session.connectPhysical(picked);
  const ver = await session.sendCommand("G 10");
  const caps = await session.sendCommand("G 1");
  const { inspectFirmware } = await import("./firmware.js");
  const info = inspectFirmware(ver, caps);
  if (!info.compatible) {
    app.board.firmwareBlocked = true;
    throw Error(info.message + " 請從「教師工具」更新電控板韌體。");
  }
  app.setBoardType(info.board);
  app.oledBitmapCapable = !!info.oledBitmap;
  app.standaloneVmCapable = !!info.standaloneVm;
  app.board.firmwareBlocked = false;
  app.board.mode = "physical";
  app.ui?.update();
  app.notify(`已連接 ${app.boardLabel()}（${picked.id}）`);
};

app.connectSimulator = async () => {
  app.vm?.stopAll();
  await session.connectSimulator();
  app.oledBitmapCapable = true;
  app.standaloneVmCapable = true;
  app.board.firmwareBlocked = false;
  app.board.mode = "simulator";
  app.setBoardType("5016B", { remember: false });
  app.ui?.update();
  app.notify("已切換至內建 5016B 互動模擬器");
};

app.disconnectBoard = async () => {
  app.vm?.stopAll();
  await session.disconnect();
  app.board.firmwareBlocked = true;
  app.ui?.update();
  app.notify("已中斷電控板連線");
};

app.flashUSBBoard = async ({ portId = null, initialize = false, boardType = app.board.boardType, onProgress = () => {} } = {}) => {
  if (app.flashing) throw Error("韌體燒錄正在執行中，請勿重複操作。");
  app.flashing = true;
  try {
    app.vm?.stopAll();
    let targetPort = portId;
    if (!targetPort) {
      const picked = await session.promptUserForPort();
      targetPort = picked.id;
    }
    const portBoard = defaultBoardForPort(session.knownPorts?.get(targetPort) || { id: targetPort });
    if (
      initialize &&
      portBoard !== boardType &&
      !window.confirm(
        `這個連接埠看起來是 ${BOARD_LABEL[portBoard]}，但你選的是 ${BOARD_LABEL[boardType] || boardType}。確定要把它設定成 ${BOARD_LABEL[boardType] || boardType} 嗎？`,
      )
    ) {
      throw Error("已取消，請重新選擇板型。");
    }
    const res = await session.flashFirmware({
      portId: targetPort,
      initialize,
      boardType,
      onProgress,
    });
    app.oledBitmapCapable = !!res.info?.oledBitmap;
    app.standaloneVmCapable = !!res.info?.standaloneVm;
    app.board.firmwareBlocked = false;
    app.board.mode = "physical";
    app.setBoardType(res.info?.board);
    app.ui?.update();
    app.notify(`${app.boardLabel()} 韌體燒錄與驗證完成！`);
    return res;
  } finally {
    app.flashing = false;
    app.ui?.update();
  }
};

app.compileStandalone = () => {
  const targets = extractTargetsFromVM(app.vm);
  return compileStandaloneTargets(targets, { autoRun: true, board: app.board.boardType });
};

app.uploadStandalone = async ({ upgradeFirmware = false, onProgress = () => {} } = {}) => {
  if (app.flashing || app.detecting) {
    throw Error("正在處理電控板連線或燒錄，請稍候。");
  }
  const compiled = app.compileStandalone();
  if (!compiled.ok) {
    throw Error(compiled.errors[0] || "積木編譯失敗，請檢查不支援的積木。");
  }
  app.flashing = true;
  try {
    app.vm?.stopAll();
    app.board.queue.cancel();
    if (session.mode !== "physical") {
      onProgress({ stage: "connect", percent: 5, message: "正在連接 USB 電控板…" });
      const res = await session.autoConnect({ allowPrompt: true });
      if (!res.connected) {
        // Unknown board: the teacher must pick 5016B or Quno in first-time setup; never tag it silently.
        const err = Error("尚未偵測到設定好的電控板，請先完成首次設定（選擇板型並燒錄韌體）。");
        err.needsSetup = true;
        err.portId = res.port;
        throw err;
      }
      app.oledBitmapCapable = !!res.info?.oledBitmap;
      app.standaloneVmCapable = !!res.info?.standaloneVm;
      app.setBoardType(res.info?.board);
      app.board.firmwareBlocked = false;
      app.board.mode = "physical";
    }

    if (!app.standaloneVmCapable) {
      if (!upgradeFirmware) {
        const err = Error("目前板子上的韌體版本較舊，尚未包含獨立執行引擎。");
        err.needsFirmwareUpgrade = true;
        err.portId = session.activePort;
        throw err;
      }
      const fw = await session.flashFirmware({
        portId: session.activePort,
        initialize: false,
        onProgress: (p) =>
          onProgress({
            stage: "firmware",
            percent: Math.round((p.percent || 0) * 0.7),
            message: `升級韌體中：${p.message}`,
          }),
      });
      app.oledBitmapCapable = !!fw.info?.oledBitmap;
      app.standaloneVmCapable = !!fw.info?.standaloneVm;
    }

    const result = await session.uploadStandaloneProgram(compiled, {
      start: true,
      onProgress: (p) =>
        onProgress({
          ...p,
          percent: upgradeFirmware ? Math.round(70 + (p.percent || 0) * 0.3) : p.percent,
        }),
    });
    app.notify(`獨立執行程式已燒錄完成（${result.bytes} 位元組）！`);
    return result;
  } finally {
    app.flashing = false;
    app.ui?.update();
  }
};

app.clearStandalone = async () => {
  if (app.flashing || app.detecting) throw Error("正在處理電控板，請稍候。");
  if (session.mode === "disconnected") throw Error("請先連接電控板。");
  app.vm?.stopAll();
  app.board.queue.cancel();
  await session.clearStandalone();
  app.notify("已清除板子內的獨立執行程式，恢復純電腦連線模式。");
};

// AI Model management
app.cancelModelLoad = () => {
  if (!app.modelLoad) return;
  app.modelLoad.controller.abort();
  app.modelLoad = null;
  app.ai.cancelLoad();
};

app.loadModel = async (getFiles) => {
  app.cancelModelLoad();
  const task = { controller: new AbortController(), stage: "正在讀取模型" };
  app.modelLoad = task;
  const options = {
    signal: task.controller.signal,
    onProgress: (stage) => {
      if (app.modelLoad === task) {
        task.stage = stage;
        app.ui?.update();
      }
    },
  };
  try {
    await app.ai.replace(async () => {
      const files = await getFiles(options);
      if (options.signal.aborted) throw new Cancelled();
      options.onProgress("正在準備辨識模型，畫面短暫不動是正常的");
      return createModel(files, app.media, options);
    });
    app.refresh();
    app.notify("模型已載入：" + app.ai.model.name);
  } catch (e) {
    if (options.signal.aborted) throw new Cancelled();
    throw e;
  } finally {
    if (app.modelLoad === task) {
      app.modelLoad = null;
      app.ui?.update();
    }
  }
};

app.loadFiles = (files) => app.loadModel(async () => files);
const sameLink = (link) => String(link).trim().replace(/\/+$/, "");

app.loadLink = async (link, { force = false } = {}) => {
  if (!force && !app.modelLoad && app.ai.model?.link === sameLink(link)) return;
  await app.loadModel((options) => linkModel(link, options));
  if (app.ai.model) app.ai.model.link = sameLink(link);
};

app.chooseZIP = () =>
  new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip";
    input.oncancel = () => reject(new Cancelled());
    input.onchange = async () => {
      try {
        if (!input.files[0]) throw new Cancelled();
        if (input.files[0].size > 128 * 1024 * 1024)
          throw Error("模型超過 128 MB");
        await app.loadModel(async (options) => {
          options.onProgress("正在讀取 ZIP 模型檔案");
          return unzipModel(await input.files[0].arrayBuffer());
        });
        resolve();
      } catch (e) {
        reject(e);
      }
    };
    input.click();
  });

app.refresh = () => app.vm?.runtime.requestToolboxExtensionsUpdate();

function handleStorageInit(storage) {
  // Passing our own onStorageInit replaces scratch-gui's default one, so the official asset
  // sources must be registered here. The sprite/backdrop/costume/sound library files (named by
  // md5) are NOT shipped inside the scratch-gui package; they are fetched from Scratch's CDN on
  // first use. Only the AI model, PoseNet weights, firmware and the editor itself work offline.
  storage.addOfficialScratchWebStores();

  // Override default project (ID 0) with YZESBlock's custom pistachio stage & animated mascots
  const defaultBundle = __YZES_DEFAULT_PROJECT__;
  const storeCustomDefault = () => {
    const encoder = new TextEncoder();
    for (const pid of [0, "0"]) {
      storage.builtinHelper._store(
        storage.AssetType.Project,
        storage.DataFormat.JSON,
        JSON.stringify(defaultBundle.project),
        pid,
      );
    }
    for (const asset of defaultBundle.assets) {
      storage.builtinHelper._store(
        storage.AssetType.ImageVector,
        storage.DataFormat.SVG,
        encoder.encode(asset.svg),
        asset.id,
      );
    }
  };
  const origCache = storage.cacheDefaultProject.bind(storage);
  storage.cacheDefaultProject = () => {
    origCache();
    storeCustomDefault();
  };
  storeCustomDefault();
}

function handleVmInit(vm) {
  if (app.vm) return;
  app.vm = vm;
  app.stageEvents = [];
  app.hardwareThreads = new Set();
  app.media = new Media();

  for (const event of ["webglcontextlost", "webglcontextrestored"]) {
    document.addEventListener(
      event,
      (e) => {
        if (e.target !== vm.runtime.renderer?._gl?.canvas) return;
        const lost = event === "webglcontextlost";
        app.stageEvents.push(
          new Date().toLocaleTimeString() +
            (lost ? " 舞台繪圖中斷" : " 舞台繪圖連線恢復"),
        );
        if (app.stageEvents.length > 8) app.stageEvents.shift();
        if (lost) {
          if (!app.flashing && app.ai.model) vm.stopAll();
          app.notify("舞台繪圖中斷。請先儲存作品；若舞台仍是空白，再重新開啟作品。");
        }
      },
      true,
    );
  }

  applyBlockTheme(null, vm.runtime);

  app.ai.beforeSwap = () => {
    for (const label of app.ai.model?.labels || []) app.classHistory.add(label);
    return app.media.microphoneOff();
  };

  app.board.onDisconnect = () => {
    app.board.firmwareBlocked = true;
    app.board.painted = null;
    app.board.liveAt = 0;
    app.board.queue.cancel();
    for (const thread of app.hardwareThreads) {
      if (vm.runtime.threads.includes(thread)) vm.runtime._stopThread(thread);
    }
    app.hardwareThreads.clear();
    app.ui?.update();
  };

  const getBlocksXML = vm.runtime.getBlocksXML.bind(vm.runtime);
  vm.runtime.getBlocksXML = (target) =>
    filterBoardCategories(getBlocksXML(target), app.board.boardType).map((item) =>
      item.id === "classroom5016"
        ? { ...item, xml: labelHardwareXML(item.xml) }
        : item.id === "quno"
          ? { ...item, xml: labelQunoXML(item.xml) }
          : item.id === "classroomAI"
            ? { ...item, xml: labelAIXML(item.xml) }
            : item,
    );

  vm.runtime.on("PROJECT_STOP_ALL", () => {
    app.ai.stop();
    app.media.stop().catch(() => {});
    if (session.mode === "disconnected" || app.board.firmwareBlocked) {
      app.board.buzzerEpoch++;
      app.board.queue.cancel();
      app.stopPromise = app.board.queue.tail;
    } else {
      app.stopPromise = app.board.stop();
    }
    app.stopPromise.catch((e) => {
      if (!(e instanceof Cancelled)) app.notify(e.message);
    });
  });

  // Save AI model assets inside .sb3
  const saveSb3 = vm.saveProjectSb3.bind(vm);
  vm.saveProjectSb3 = async (...args) => {
    const model = app.ai.model;
    return saveModelToProject(await saveSb3(...args), model);
  };

  // Load .sb3 with automatic legacy NKNU 5016B block migration, WebGL skin cleanup, and AI model restore
  const origLoadProject = vm.loadProject.bind(vm);
  let loadEpoch = 0;
  let projectQueue = Promise.resolve();

  const openProject = async (epoch, rawInput, args) => {
    if (epoch !== loadEpoch) throw new Cancelled();
    let candidate;
    try {
      const migrated = await migrateProjectInput(rawInput);
      const input = migrated.input;

      const files = await readProjectModel(rawInput);
      if (files) {
        app.notify("正在準備作品裡的 AI 模型，請稍候…");
        candidate = await createModel(files, app.media);
      }
      if (epoch !== loadEpoch) throw new Cancelled();

      vm.stopAll();
      app.classHistory = new Set(await readProjectClassSelections(input));

      const renderer = vm.runtime.renderer;
      const costumeIds = () =>
        new Set(
          vm.runtime.targets.flatMap((t) =>
            (t.sprite?.costumes || []).map((c) => c.skinId),
          ),
        );
      const previous = costumeIds();
      try {
        await origLoadProject(input, ...args);
      } finally {
        const retained = costumeIds();
        for (const d of Object.values(renderer?._allDrawables || {})) {
          if (d?.skin) retained.add(d.skin.id);
        }
        for (const id of previous) {
          if (renderer?._allSkins?.[id] && !retained.has(id)) {
            renderer.destroySkin(id);
          }
        }
      }

      if (candidate) {
        const pending = candidate;
        candidate = null;
        await app.ai.replace(async () => pending);
      } else {
        await app.ai.reset();
      }

      if (migrated.convertedCount > 0 || migrated.warnings.length > 0) {
        const msg = [
          migrated.convertedCount > 0
            ? `已自動升級 ${migrated.convertedCount} 個舊版 5016B 積木`
            : "",
          migrated.warnings.length > 0
            ? `${migrated.warnings.length} 種非 5016B 舊積木已轉為安全佔位`
            : "",
        ]
          .filter(Boolean)
          .join("；");
        app.notify(msg);
      }
      const boardNotice = projectBoardNotice(vm.runtime.targets, app.board.boardType);
      if (boardNotice) app.notify(boardNotice);

      app.refresh();
    } catch (e) {
      candidate?.dispose();
      if (!(e instanceof Cancelled)) app.notify("開啟作品失敗：" + e.message);
      throw e;
    }
  };

  vm.loadProject = (input, ...args) => {
    const epoch = ++loadEpoch;
    const result = projectQueue.then(() => openProject(epoch, input, args));
    projectQueue = result.catch(() => {});
    return result;
  };

  // Register first-party YZESBlock extensions immediately so default & loaded projects resolve opcodes
  for (const ext of extensions(app)) {
    const service = vm.extensionManager._registerInternalExtension(ext);
    vm.extensionManager._loadedExtensions.set(ext.getInfo().id, service);
  }

  setTimeout(() => {
    app.ui = buildUI(app);
    app.refresh();
    window.dispatchEvent(new Event("yzesblock-ready"));
  }, 0);
}

window.YZESBlock = app;
window.NKNUCustomize = app;

// Mount official Scratch 3 GUI
const mountTarget = document.getElementById("app") || (() => {
  const el = document.createElement("div");
  el.id = "app";
  document.body.append(el);
  return el;
})();

const GUI = typeof ScratchGUI === "function" ? ScratchGUI : ScratchGUI.default;
const { AppStateHOC, setAppElement } = ScratchGUI;
setAppElement?.(mountTarget);
const WrappedGUI = AppStateHOC(GUI);

ReactDOM.render(
  React.createElement(WrappedGUI, {
    projectId: 0,
    canEditTitle: true,
    // Local projects use the File menu. Enabling cloud creation uploads the starter project.
    canCreateNew: false,
    canSave: false,
    showComingSoon: false,
    isScratchDesktop: false,
    showTelemetryModal: false,
    isTelemetryEnabled: false,
    basePath: "./",
    onStorageInit: handleStorageInit,
    onVmInit: handleVmInit,
  }),
  mountTarget,
);

// Register offline PWA service worker when served over HTTPS or localhost
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}
