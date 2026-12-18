import { renderAIExample } from "./ai-example.js";
import { createPreview } from "./ai-preview.js";
import { createSimulatorPanel } from "./simulator/simulator-panel.js";
import { Cancelled } from "./core.js";
import { tf } from "./models.js";
import { defaultBoardForPort } from "./firmware.js";

export function buildUI(app) {
  const preview = createPreview(app);
  const simPanel = createSimulatorPanel(app.simulator, {
    onClose: () => {},
  });
  document.body.append(simPanel.element);

  const dialog = document.createElement("dialog");
  dialog.id = "nknu-dialog";
  document.body.append(dialog);
  dialog.addEventListener("close", () => app.cancelModelLoad?.());
  dialog.addEventListener("cancel", (e) => {
    if (app.flashing || app.detecting) e.preventDefault();
  });
  window.addEventListener("beforeunload", (e) => {
    if (app.flashing || app.detecting) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  const action = (fn) => async () => {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof Cancelled)) app.notify(e.message);
    }
  };

  function panel(titleText) {
    dialog.setAttribute("aria-label", titleText);
    dialog.replaceChildren();
    const h = document.createElement("h2");
    h.textContent = titleText;
    dialog.append(h);
    if (!dialog.open) dialog.showModal();
  }

  function closeButton(label = "關閉") {
    const b = document.createElement("button");
    b.textContent = label;
    b.className = "nknu-dialog-close";
    b.onclick = () => dialog.close();
    dialog.append(b);
    return b;
  }

  // 1. Connection & Simulator Dialog
  function openConnectionMenu() {
    panel("電控板連線");
    const statusText = document.createElement("pre");
    const modeLabel =
      app.session.mode === "physical"
        ? `USB 實體連線（${app.boardLabel()} · ${app.session.activePort || "已連接"}${app.board.boardType === "quno" ? "" : app.board.oledBitmap ? " · 支援中文 OLED" : " · 原版英數韌體"}）`
        : app.session.mode === "simulator"
          ? "內建 5016B 互動模擬器"
          : "尚未連線";
    statusText.textContent = `目前狀態：${modeLabel}`;
    dialog.append(statusText);

    const actions = document.createElement("div");
    actions.className = "yzes-firmware-actions";

    const usbBtn = document.createElement("button");
    usbBtn.className = "nknu-primary";
    usbBtn.textContent = "USB 自動尋找並連接電控板";
    usbBtn.onclick = action(async () => {
      usbBtn.disabled = true;
      statusText.textContent = "正在尋找並檢查電控板（5016B／Quno）…";
      try {
        const res = await app.connectUSB({ allowPrompt: true });
        if (res.connected) {
          dialog.close();
        } else {
          openFirmwareDialog({
            portId: res.port,
            reason: "需要確認或初始化電控板韌體",
            initialize: true,
          });
        }
      } finally {
        usbBtn.disabled = false;
      }
    });

    const pickPortBtn = document.createElement("button");
    pickPortBtn.textContent = "選擇其他 USB 連接埠";
    pickPortBtn.onclick = action(async () => {
      await app.selectNewUSBPort();
      dialog.close();
    });

    const simBtn = document.createElement("button");
    simBtn.textContent =
      app.session.mode === "simulator" ? "顯示 5016B 模擬器面板" : "啟用內建 5016B 模擬器";
    simBtn.onclick = action(async () => {
      await app.connectSimulator();
      simPanel.show();
      dialog.close();
    });

    actions.append(usbBtn, pickPortBtn, simBtn);

    if (app.session.mode !== "disconnected") {
      const discBtn = document.createElement("button");
      discBtn.textContent = "中斷連線";
      discBtn.onclick = action(async () => {
        await app.disconnectBoard();
        simPanel.hide();
        dialog.close();
      });
      actions.append(discBtn);
    }

    dialog.append(actions);

    if (!app.session.serial.supported) {
      const warn = document.createElement("p");
      warn.className = "error";
      warn.textContent =
        "此瀏覽器尚未支援 Web Serial API（建議使用 Chrome 或 Edge 連線實體板）；您仍可直接使用「內建 5016B 模擬器」測試所有積木與中文 OLED。";
      dialog.append(warn);
    } else {
      const hint = document.createElement("p");
      hint.textContent =
        "插上電控板 USB 線後按「USB 自動尋找並連接電控板」，在瀏覽器彈出視窗選取連接埠（5016B 為 USB-Serial CH340，Quno 為 Arduino Uno）即可直接連線，不需安裝任何背景助手。";
      dialog.append(hint);
    }

    closeButton();
  }

  // 2. AI Model Dialog
  function openModelDialog(loaded = false, link = "", editing = false) {
    panel("AI 模型");
    const details = document.createElement("pre");
    const m = app.ai.model;
    details.textContent = m
      ? `名稱：${m.name}\n類型：${m.type}\n類別：${m.labels.join("、")}\n狀態：${app.ai.status}`
      : `狀態：${app.ai.status}`;
    if (app.ai.loadError) details.textContent += `\n原因：${app.ai.loadError}`;
    dialog.append(details);

    if (m && !editing) {
      const next = document.createElement("section");
      next.className = "yzes-model-success";
      const title = document.createElement("strong");
      title.textContent = loaded ? "模型載入成功，來試看看！" : "模型已準備好";
      const hint = document.createElement("p");
      hint.textContent = "先試辨識，看看 AI 認出什麼，再用積木控制作品。";
      const start = document.createElement("button");
      start.className = "nknu-primary";
      start.textContent = `開啟${m.type === "聲音" ? "麥克風" : "攝影機"}並試看看`;
      start.onclick = () => {
        dialog.close();
        preview.show(true);
      };
      next.append(title, hint, start);

      const actions = document.createElement("div");
      actions.className = "yzes-firmware-actions";
      const example = document.createElement("button");
      example.textContent = "查看辨識積木範例";
      example.onclick = aiExample;
      const change = document.createElement("button");
      change.textContent = "更換模型";
      change.onclick = async () => {
        await preview.finish();
        openModelDialog(false, "", true);
      };
      actions.append(example, change);
      const note = document.createElement("p");
      note.textContent = "模型會跟作品一起儲存。按下試用按鈕才會開啟裝置，不會執行積木。";
      dialog.append(next, actions, note);
      closeButton();
      if (loaded) start.focus();
      return;
    }

    const input = document.createElement("input");
    input.type = "url";
    input.value = link;
    input.placeholder = "貼上 Teachable Machine 模型連結";
    input.setAttribute("aria-label", "模型共用連結");
    const linkRow = document.createElement("div");
    linkRow.className = "yzes-model-link-row";
    const paste = document.createElement("button");
    paste.textContent = "貼上";
    const clipboardHint = document.createElement("p");
    clipboardHint.className = "yzes-clipboard-hint";
    clipboardHint.setAttribute("role", "status");
    clipboardHint.hidden = true;
    paste.onclick = async () => {
      paste.disabled = true;
      try {
        if (!navigator.clipboard?.readText) throw Error("unavailable");
        const text = (await navigator.clipboard.readText()).trim();
        if (!input.isConnected) return;
        clipboardHint.hidden = false;
        if (!text) {
          clipboardHint.textContent = "剪貼簿沒有文字，請先複製模型共用連結。";
          return;
        }
        input.value = text;
        clipboardHint.textContent = "連結已貼上，請按「載入連結」。";
      } catch {
        if (!input.isConnected) return;
        clipboardHint.hidden = false;
        clipboardHint.textContent =
          "無法讀取剪貼簿。請點選連結欄，按 Ctrl+V（Mac：⌘V）貼上。";
        input.focus();
      } finally {
        paste.disabled = false;
      }
    };
    linkRow.append(input, paste);
    dialog.append(linkRow, clipboardHint);

    const load = document.createElement("button");
    load.textContent = "載入連結";
    load.className = "nknu-primary";
    load.onclick = action(async () => {
      load.disabled = true;
      try {
        await app.loadLink(input.value, { force: true });
        if (dialog.open && input.isConnected) openModelDialog(true, input.value);
      } finally {
        load.disabled = false;
      }
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing && !load.disabled) {
        e.preventDefault();
        load.click();
      }
    });

    const zip = document.createElement("button");
    zip.textContent = "匯入 ZIP";
    zip.onclick = action(async () => {
      await app.chooseZIP();
      if (dialog.open && input.isConnected) openModelDialog(true);
    });

    const inspect = document.createElement("button");
    inspect.textContent = "辨識預覽";
    inspect.onclick = () => {
      dialog.close();
      preview.show();
    };

    const actions = document.createElement("div");
    actions.className = "nknu-model-actions";
    actions.append(load, zip, inspect);
    dialog.append(actions);

    const busy = document.createElement("div");
    busy.className = "yzes-model-busy";
    busy.hidden = !app.modelLoad;
    busy.setAttribute("role", "progressbar");
    busy.setAttribute("aria-label", "模型載入中");
    const progress = document.createElement("p");
    progress.className = "yzes-model-progress";
    progress.setAttribute("role", "status");
    progress.textContent = app.modelLoad?.stage || "";
    const cancel = document.createElement("button");
    cancel.className = "yzes-model-cancel";
    cancel.textContent = "取消載入";
    cancel.hidden = !app.modelLoad;
    cancel.onclick = () => app.cancelModelLoad();
    dialog.append(busy, progress, cancel);

    const tip = document.createElement("p");
    tip.textContent =
      "支援 Teachable Machine 影像、聲音及姿勢分類（TensorFlow.js 4.x 本機推論）。模型會跟 .sb3 作品一起儲存，離線也能直接開啟推論。";
    dialog.append(tip);
    closeButton();
  }

  async function aiExample() {
    await preview.finish();
    panel("用積木讓 AI 控制作品");
    const hint = document.createElement("p");
    hint.textContent =
      "在「程式」分頁，依序從「事件、控制、運算、外觀、AI 辨識」拖出下列積木。按綠旗後才會執行。";
    const stack = document.createElement("div");
    stack.className = "yzes-ai-example";
    const name = app.ai.model?.labels[0] || "你的類別";
    const tip = document.createElement("p");
    tip.textContent =
      "這是排列範例，不會自動新增或執行積木。範例使用「信心度 > 80」，門檻可以依模型表現調整。";
    dialog.append(hint, stack, tip);
    renderAIExample(app.blocks, stack, {
      label: name,
      speech: app.ai.model?.type === "聲音",
    });
    const back = document.createElement("button");
    back.textContent = "回到模型";
    back.onclick = () => openModelDialog();
    dialog.append(back);
    const toCode = closeButton("回到積木編輯");
    toCode.onclick = () => {
      [...document.querySelectorAll('[role="tab"]')]
        .find((tab) => ["程式", "Code"].includes(tab.textContent.trim()))
        ?.click();
      dialog.close();
    };
  }

  // 3. Pure Web Serial STK500v1 Firmware Update Dialog
  function openFirmwareDialog({ portId = null, reason = "", initialize = false } = {}) {
    panel("修復／更新電控板韌體（瀏覽器直接燒錄）");
    const desc = document.createElement("p");
    desc.textContent =
      (reason ? `${reason}。` : "") +
      "此工具會直接在瀏覽器透過 Web Serial（STK500v1 協定）確認 ATmega328P 晶片、寫入並讀回驗證內建的 YZES 韌體（5016B 與 Quno 共用），完成後 5016B 的 OLED 即可顯示繁體中文。";
    dialog.append(desc);

    const progressBox = document.createElement("div");
    progressBox.className = "yzes-flash-progress";
    progressBox.hidden = true;
    const caption = document.createElement("div");
    caption.className = "yzes-flash-caption";
    const barOuter = document.createElement("div");
    barOuter.style.cssText = "height:10px;border-radius:6px;background:#dce4d4;overflow:hidden;";
    const barInner = document.createElement("div");
    barInner.style.cssText = "height:100%;width:0%;background:#708f68;transition:width .2s ease;";
    barOuter.append(barInner);
    progressBox.append(caption, barOuter);
    dialog.append(progressBox);

    const initCheckLabel = document.createElement("label");
    initCheckLabel.style.cssText = "display:flex;align-items:center;gap:8px;margin:12px 0;cursor:pointer;";
    const initCheck = document.createElement("input");
    initCheck.type = "checkbox";
    initCheck.checked = initialize;
    initCheckLabel.append(initCheck, document.createTextNode("同時寫入板型代碼（新板子或第一次給 YZESBlock 使用請勾選）"));
    dialog.append(initCheckLabel);

    // First-time setup: the teacher picks the board; a port with the Arduino USB chip preselects Quno.
    const knownPort = portId ? app.session.knownPorts?.get(portId) || { id: portId } : null;
    let boardType = knownPort ? defaultBoardForPort(knownPort) : app.board.boardType || "5016B";
    const boardBox = document.createElement("fieldset");
    boardBox.style.cssText = "margin:0 0 12px;border:1px solid #c9d4c2;border-radius:8px;padding:8px 12px;";
    const legend = document.createElement("legend");
    legend.textContent = "這塊板子是";
    boardBox.append(legend);
    for (const [value, text] of [["5016B", "5016B（億載）"], ["quno", "Quno（廣達游於智）"]]) {
      const label = document.createElement("label");
      label.style.cssText = "display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "yzes-board-type";
      radio.value = value;
      radio.checked = value === boardType;
      radio.onchange = () => {
        if (radio.checked) boardType = value;
      };
      label.append(radio, document.createTextNode(text));
      boardBox.append(label);
    }
    const qunoNote = document.createElement("p");
    qunoNote.style.cssText = "margin:4px 0 0;font-size:13px;";
    qunoNote.textContent = "會蓋掉板子現有程式；之後要回 Qblock，在 Qblock 按『燒錄即時模式韌體』即可。";
    boardBox.append(qunoNote);
    const syncBoardBox = () => {
      boardBox.disabled = !initCheck.checked;
      boardBox.style.opacity = initCheck.checked ? "1" : "0.5";
    };
    initCheck.onchange = syncBoardBox;
    syncBoardBox();
    dialog.append(boardBox);

    const actions = document.createElement("div");
    actions.className = "yzes-firmware-actions";
    const startBtn = document.createElement("button");
    startBtn.className = "nknu-primary";
    startBtn.textContent = "選擇連接埠並開始更新韌體";
    const closeBtn = closeButton();
    actions.append(startBtn, closeBtn);
    dialog.append(actions);

    startBtn.onclick = action(async () => {
      startBtn.disabled = true;
      closeBtn.disabled = true;
      initCheck.disabled = true;
      boardBox.disabled = true;
      progressBox.hidden = false;
      try {
        await app.flashUSBBoard({
          portId,
          initialize: initCheck.checked,
          boardType,
          onProgress: ({ percent = 0, message = "" }) => {
            barInner.style.width = `${Math.max(5, Math.min(100, percent))}%`;
            caption.textContent = message;
          },
        });
        barInner.style.width = "100%";
      } catch (err) {
        caption.textContent = "燒錄未完成：" + err.message;
        barInner.style.background = "#b85c4f";
      } finally {
        startBtn.disabled = false;
        closeBtn.disabled = false;
        initCheck.disabled = false;
        syncBoardBox();
      }
    });
  }

  // 3.5 Standalone Arduino Upload Dialog (on-demand button)
  function openStandaloneDialog() {
    panel("燒錄獨立執行（免電腦獨立運作）");
    const intro = document.createElement("p");
    intro.textContent =
      "平常可直接使用電腦連線模式；需要讓 Arduino 拔掉電腦獨立運作（例如改接行動電源）時，再按下方按鈕將目前「當綠旗被點擊」的電控板積木寫入板子。";
    dialog.append(intro);

    const compiled = app.compileStandalone();
    const summary = document.createElement("pre");
    const connText =
      app.session.mode === "physical"
        ? `USB 已連線（${app.boardLabel()} · ${app.session.activePort || "已連接"}${app.standaloneVmCapable ? " · 支援獨立執行" : " · 需先升級韌體"}）`
        : "尚未連接實體 USB 電控板（按下按鈕時會自動連接）";
    const lines = [`連線狀態：${connText}`];
    if (compiled.ok) {
      lines.push(
        `編譯狀態：可燒錄（${compiled.stats.blocks} 個積木 · ${compiled.stats.bytes} / ${compiled.stats.maxBytes} 位元組 · 使用 ${compiled.stats.variables} 個變數槽）`,
      );
    } else {
      lines.push("編譯狀態：尚未通過檢查，請調整以下項目：");
      for (const e of compiled.errors) lines.push(`  • ${e}`);
    }
    if (compiled.warnings.length) {
      lines.push("提醒：");
      for (const w of compiled.warnings) lines.push(`  • ${w}`);
    }
    summary.textContent = lines.join("\n");
    dialog.append(summary);

    const progressBox = document.createElement("div");
    progressBox.className = "yzes-flash-progress";
    progressBox.hidden = true;
    const caption = document.createElement("div");
    caption.className = "yzes-flash-caption";
    const barOuter = document.createElement("div");
    barOuter.style.cssText =
      "height:10px;border-radius:6px;background:#dce4d4;overflow:hidden;";
    const barInner = document.createElement("div");
    barInner.style.cssText =
      "height:100%;width:0%;background:#708f68;transition:width .2s ease;";
    barOuter.append(barInner);
    progressBox.append(caption, barOuter);
    dialog.append(progressBox);

    const actions = document.createElement("div");
    actions.className = "yzes-firmware-actions";

    const uploadBtn = document.createElement("button");
    uploadBtn.className = "nknu-primary";
    uploadBtn.disabled = !compiled.ok || !app.session.serial.supported;
    const needsUpgradeNow =
      app.session.mode === "physical" && !app.standaloneVmCapable;
    uploadBtn.textContent = needsUpgradeNow
      ? "升級韌體並燒錄獨立程式"
      : app.session.mode === "physical"
        ? "燒錄到 Arduino 並獨立執行"
        : "連接 USB 並燒錄獨立執行";

    const upgradeAndUploadBtn = document.createElement("button");
    upgradeAndUploadBtn.className = "nknu-primary";
    upgradeAndUploadBtn.textContent = "立即升級韌體並燒錄獨立程式";
    upgradeAndUploadBtn.hidden = true;

    const clearBtn = document.createElement("button");
    clearBtn.textContent = "清除獨立程式（恢復純連線模式）";
    clearBtn.disabled =
      app.session.mode !== "physical" || !app.standaloneVmCapable;

    const closeBtn = closeButton();
    actions.append(uploadBtn, upgradeAndUploadBtn, clearBtn, closeBtn);
    dialog.append(actions);

    if (!app.session.serial.supported) {
      const warn = document.createElement("p");
      warn.className = "error";
      warn.textContent =
        "此瀏覽器不支援 Web Serial API，請使用 Chrome 或 Edge 連接實體 Arduino 進行燒錄。";
      dialog.append(warn);
    }

    const runUpload = (upgradeFirmware) =>
      action(async () => {
        uploadBtn.disabled = true;
        upgradeAndUploadBtn.disabled = true;
        clearBtn.disabled = true;
        closeBtn.disabled = true;
        progressBox.hidden = false;
        barInner.style.background = "#708f68";
        barInner.style.width = "8%";
        caption.textContent = "準備燒錄獨立執行程式…";
        try {
          await app.uploadStandalone({
            upgradeFirmware,
            onProgress: ({ percent = 0, message = "" }) => {
              barInner.style.width = `${Math.max(5, Math.min(100, percent))}%`;
              caption.textContent = message;
            },
          });
          barInner.style.width = "100%";
          upgradeAndUploadBtn.hidden = true;
          clearBtn.disabled = false;
        } catch (err) {
          caption.textContent = "燒錄未完成：" + err.message;
          barInner.style.background = "#b85c4f";
          if (err.needsSetup) {
            openFirmwareDialog({ portId: err.portId, reason: err.message.replace(/。$/, ""), initialize: true });
            return;
          }
          if (err.needsFirmwareUpgrade) {
            upgradeAndUploadBtn.hidden = false;
            upgradeAndUploadBtn.disabled = false;
          }
        } finally {
          uploadBtn.disabled = !compiled.ok || !app.session.serial.supported;
          closeBtn.disabled = false;
          clearBtn.disabled =
            app.session.mode !== "physical" || !app.standaloneVmCapable;
        }
      });

    uploadBtn.onclick = runUpload(needsUpgradeNow);
    upgradeAndUploadBtn.onclick = runUpload(true);
    clearBtn.onclick = action(async () => {
      clearBtn.disabled = true;
      try {
        await app.clearStandalone();
        caption.textContent = "已清除板子內的獨立執行程式。";
        progressBox.hidden = false;
        barInner.style.width = "100%";
      } finally {
        clearBtn.disabled =
          app.session.mode !== "physical" || !app.standaloneVmCapable;
      }
    });
  }

  // 4. Teacher Tools Dialog
  function openTeacherMenu() {
    panel("教師工具");
    const intro = document.createElement("p");
    intro.textContent =
      "管理電控板（5016B／Quno）韌體、內建互動模擬器與系統診斷資訊。";
    dialog.append(intro);

    const list = document.createElement("div");
    list.style.cssText = "display:grid;gap:10px;margin:14px 0;";

    const btnFlash = document.createElement("button");
    btnFlash.className = "nknu-primary";
    btnFlash.textContent = "修復／更新電控板韌體（5016B／Quno）";
    btnFlash.onclick = () => openFirmwareDialog({ portId: app.session.activePort });

    const btnSim = document.createElement("button");
    btnSim.textContent = simPanel.element.hidden
      ? "開啟內建 5016B 互動模擬器面板"
      : "收合 5016B 互動模擬器面板";
    btnSim.onclick = action(async () => {
      if (simPanel.element.hidden) {
        if (app.session.mode !== "simulator") await app.connectSimulator();
        simPanel.show();
      } else {
        simPanel.hide();
      }
      dialog.close();
    });

    const btnDiag = document.createElement("button");
    btnDiag.textContent = "檢視系統與硬體診斷資訊";
    btnDiag.onclick = openDiagnostics;

    list.append(btnFlash, btnSim, btnDiag);
    dialog.append(list);
    closeButton();
  }

  async function openDiagnostics() {
    panel("系統與硬體診斷資訊");
    const pre = document.createElement("pre");
    const swStatus = navigator.serviceWorker?.controller ? "已啟用離線快取" : "未啟用或首次載入中";
    const lines = [
      `版本：YZESBlock ${app.version} (${app.builtAt})`,
      `核心架構：Pure Open-Source Scratch 3 + Web Serial (零背景橋接程式)`,
      `Web Serial 支援：${app.session.serial.supported ? "是" : "否"}`,
      `連線模式：${app.session.mode} (${app.session.activePort || "無"})`,
      `板型：${app.boardLabel()}`,
      `中文點陣 OLED 支援：${app.board.oledBitmap ? "是" : "否"}`,
      `獨立執行燒錄支援：${app.standaloneVmCapable ? "是" : "否"}`,
      `TensorFlow.js：v${tf.version.tfjs} (Backend: ${tf.getBackend()}, Tensors: ${tf.memory().numTensors})`,
      `AI 模型：${app.ai.model ? `${app.ai.model.name} (${app.ai.model.type})` : "未載入"}`,
      `PWA 離線狀態：${swStatus}`,
    ];
    if (app.stageEvents?.length) {
      lines.push(`舞台紀錄：${app.stageEvents.join(" / ")}`);
    }
    pre.textContent = lines.join("\n");
    const copy = document.createElement("button");
    copy.className = "nknu-primary";
    copy.textContent = "複製診斷資訊";
    copy.onclick = action(async () => {
      await navigator.clipboard.writeText(pre.textContent);
      app.notify("診斷資訊已複製");
    });
    dialog.append(copy, pre);
    closeButton();
  }

  // 5. Help Dialog
  function openHelp() {
    panel("YZESBlock 使用說明");
    const content = document.createElement("div");
    content.innerHTML = `
      <p><strong>YZESBlock ${app.version}</strong> 由台南市億載國小資訊團隊設計，採用 100% 開源架構與瀏覽器原生 Web Serial 技術，免安裝背景程式即可控制 5016B 電控板與執行 Teachable Machine AI 推論。</p>
      <p><strong>1. 連接電控板或模擬器</strong>：點選右上角「電控板」狀態按鈕，可透過 USB 直接連接實體 5016B，或開啟「內建 5016B 模擬器」在畫面右側即時測試燈條、矩陣、中文 OLED、馬達與所有感測器滑桿。</p>
      <p><strong>2. AI 模型與離線保存</strong>：點選「AI 模型」貼上 Teachable Machine 共用連結或匯入 ZIP。透過「檔案 → 下載到你的電腦」儲存 <code>.sb3</code> 時，AI 模型會一併封裝進檔案中，斷網也能直接開啟推論。</p>
      <p><strong>3. 舊作品自動升級</strong>：直接開啟舊版教室作品或原版 NKNUBLOCK 的 5016B <code>.sb3</code> 作品時，系統會自動將相容的舊硬體積木升級為 YZESBlock「電控板」積木。</p>
      <p><small>開源授權：本專案基於 Scratch Foundation 開源元件（AGPL-3.0）與 TensorFlow.js（Apache-2.0）建置。</small></p>
    `;
    dialog.append(content);
    closeButton();
  }

  // Mount top header bar buttons & status pill into Scratch GUI's MenuBar
  let statusBadge = null;
  function mountMenuBarItems() {
    if (document.getElementById("yzes-menubar-slot")) return;
    const menuBar = document.querySelector('[class*="menu-bar_menu-bar_"]');
    if (!menuBar) return;

    // Replace default Scratch logo with YZES crest + brand
    const scratchLogo = menuBar.querySelector('[class*="menu-bar_scratch-logo_"]');
    if (scratchLogo) scratchLogo.style.display = "none";

    // Localize Scratch GUI's English "Settings" label into Traditional Chinese
    for (const span of menuBar.querySelectorAll("span")) {
      if (span.textContent.trim() === "Settings") {
        span.textContent = "設定";
      }
    }

    const mainMenu = menuBar.querySelector('[class*="menu-bar_main-menu_"]') || menuBar;
    const brandBox = document.createElement("div");
    brandBox.className = "yzes-header-brand";
    brandBox.innerHTML = `
      <img class="yzes-logo" src="classroom-assets/yzes-logo.gif" alt="億載國小校徽">
      <div class="yzes-brand">
        <strong>YZESBlock</strong>
        <span>台南市 億載國小 資訊團隊</span>
      </div>
    `;
    mainMenu.prepend(brandBox);

    const navGroup = document.createElement("div");
    navGroup.id = "yzes-menubar-slot";
    navGroup.className = "yzes-menubar-group";

    for (const [label, handler] of [
      ["燒錄獨立執行", openStandaloneDialog],
      ["AI 模型", () => openModelDialog()],
      ["教師工具", openTeacherMenu],
      ["說明", openHelp],
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nknu-main-menu yzes-nav-btn";
      btn.textContent = label;
      btn.onclick = handler;
      navGroup.append(btn);
    }
    mainMenu.append(navGroup);

    const accountGroup =
      menuBar.querySelector('[class*="menu-bar_account-info-group_"]') || menuBar;
    statusBadge = document.createElement("button");
    statusBadge.type = "button";
    statusBadge.id = "yzes-board-status";
    statusBadge.setAttribute("role", "status");
    statusBadge.setAttribute("aria-live", "polite");
    statusBadge.onclick = openConnectionMenu;
    accountGroup.prepend(statusBadge);
    syncBoardBadge();
  }

  function syncBoardBadge() {
    if (!statusBadge) return;
    if (app.session.mode === "physical") {
      statusBadge.dataset.state = "connected";
      statusBadge.textContent = `${app.boardLabel()}：USB 已連線${app.board.boardType !== "quno" && app.board.oledBitmap ? "（中文 OLED）" : ""}`;
    } else if (app.session.mode === "simulator") {
      statusBadge.dataset.state = "simulator";
      statusBadge.textContent = "電控板：內建模擬器";
    } else {
      statusBadge.dataset.state = "disconnected";
      statusBadge.textContent = `${app.boardLabel()}：尚未連線`;
    }
  }

  const observer = new MutationObserver(() => mountMenuBarItems());
  observer.observe(document.body, { childList: true, subtree: true });
  mountMenuBarItems();

  return {
    model: () => openModelDialog(),
    standalone: openStandaloneDialog,
    aiExample,
    connection: openConnectionMenu,
    teacher: openTeacherMenu,
    help: openHelp,
    simulator: simPanel,
    poll: syncBoardBadge,
    cameraError(err) {
      app.notify(err.message || "攝影機開啟失敗");
    },
    update() {
      syncBoardBadge();
      preview.update();
      const busy = dialog.querySelector(".yzes-model-busy");
      const prog = dialog.querySelector(".yzes-model-progress");
      const cancel = dialog.querySelector(".yzes-model-cancel");
      if (busy) busy.hidden = !app.modelLoad;
      if (prog) prog.textContent = app.modelLoad?.stage || "";
      if (cancel) cancel.hidden = !app.modelLoad;
    },
  };
}
