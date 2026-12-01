# YZESBlock 1.0（億載國小 AI 電控積木平台）

**YZESBlock 1.0** 是由**台南市億載國小資訊團隊**打造的 **100% 自主開源、免安裝即可離線使用**的 Scratch 3 電控板與 AI 教學平台（徹底脫離舊版 `NKNUBLOCK.exe`、黑盒壓縮檔與 Windows `.NET` 背景限制）。

> 註：若需回退舊版 NKNUBLOCK 4.0.2 封裝路線，穩定版完整保留於 `main` 分支（`v0.2.18`）。

---

## 核心特色

1. **瀏覽器原生 Web Serial 連線與純 JS 韌體燒錄（零背景橋接程式）**
   - 直接透過 Chrome／Edge 內建 **Web Serial API** 以 `115200 8N1` 控制 5016B 電控板（支援 Windows、macOS、Chromebook、Linux）。
   - 內建純 JavaScript **`STK500v1`（Optiboot / Old Bootloader 雙速自動探測）燒錄器**（[stk500.js](src/transport/stk500.js)），在瀏覽器內先唯讀確認 `ATmega328P` 晶片簽章，再寫入並逐頁讀回核對 [YZES5016B.hex](firmware/YZES5016B.hex)，一鍵啟用 **OLED 繁體中文點陣顯示**。
2. **內建原生 5016B 互動模擬器**
   - 免開外部視窗、免本機 WebSocket 伺服器。直接在畫面右下角模擬 8 顆全彩 RGB 燈條、8×8 LED 矩陣、**128×32 繁體中文／英數 OLED 螢幕**、Web Audio 真實音高蜂鳴器、伺服與直流馬達，以及可即時拖拉測試的超音波距離（含無回波 `999`）、溫溼度、光照、搖桿與磁力滑桿。
3. **純淨開源 Scratch 3 核心 ＋ TensorFlow.js 4.22 推論引擎**
   - 採用官方開源 `scratch-gui`（`AGPL-3.0`）與莫蘭迪「開心果・奶油白」主題，完整支援造型繪圖、音效編輯與官方角色／背景／音效素材庫，根除舊版重開作品的 DOM／造型記憶體洩漏。
   - 支援貼上 **Teachable Machine 模型共用連結**或匯入 **ZIP**（影像、聲音、姿勢分類），模型會一併封裝進 `.sb3` 作品中，離線亦能直接載入推論。
4. **舊有 `.sb3` 作品自動轉換器（Project Migrator）**
   - 原生相容既有教室版作品（`classroom5016`、`classroomAI`）。
   - 開啟舊版 `NKNUBLOCK` 的 5016B `.sb3` 作品時，自動將相容的 `NKNU_*` 積木（伺服、馬達、WS2812、8×8 矩陣、OLED、蜂鳴器、超音波、溫溼度、光照、類比搖桿／霍爾）無損轉換為 `YZESBlock` 積木（[migrator.js](src/migrator.js)）。
5. **PWA 離線快取網站 ＋ Tauri v2 輕量跨平台桌面版**
   - **PWA 網頁版（主力）**：內建 Service Worker（`sw.js`）與 `manifest.webmanifest`，首次開啟即自動快取編輯器、PoseNet 底層權重與 5016B 韌體，可安裝為桌面應用程式並支援斷網授課。
   - **Tauri v2 桌面版（選用，`src-tauri/`）**：專屬識別碼 `edu.tn.yzes.block`，內建 Rust `serialport` IPC 橋接，讓 macOS（WKWebView）與 Windows 桌面版皆具備原生 USB 連板與燒錄能力。

---

## 本機開發、測試與打包

```sh
npm install --legacy-peer-deps
npm test                  # 執行 Node.js 單元測試（STK500、模擬器、轉換器、AI 封裝等）
npm run build             # 建置純開源 PWA 網站至 dist/
npm run preview           # 啟動 http://127.0.0.1:4443 預覽伺服器
npm run test:browser      # 執行 Playwright 端到端與離線 PWA 測試（需先啟動 preview）
npm run test:firmware     # 執行 avr8js 韌體指令與 S 60 中文點陣驗證
npm run package:pwa       # 打包離線網站部署壓縮檔 dist/YZESBlock-PWA-1.0.0.zip
npm run desktop:build     # 使用 Tauri v2 建置跨平台輕量桌面安裝檔（需安裝 Rust 工具鏈）
```

---

## 授權與第三方元件

本專案移除所有未公開原始碼之二進位檔案，採用 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 開源釋出；第三方開源元件明細見 [元件來源](docs/THIRD_PARTY.md)。
