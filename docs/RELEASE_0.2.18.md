# YZES BLOCK 0.2.18｜獨立安裝版（0.2.14～0.2.18 變更彙整）

自 0.2.14 起新增 **Windows 10／11 獨立安裝版**（`YZES-BLOCK-Independent-Setup-<版本>.exe`），讓學校或家用電腦能以一般使用者權限安裝至個人帳號目錄，無須預先安裝原版 NKNUBLOCK，也不會覆蓋全機共用資料夾。同時完成編輯器積木面板整理與攝影機預覽方向修正。

## 0.2.14～0.2.18 改了什麼

### 1. 獨立使用者安裝版（`YZES-Independent.nsi`）
- **一般使用者權限安裝**：安裝至 `%LOCALAPPDATA%\YZES BLOCK Independent\<版本>`（`RequestExecutionLevel user`），建立桌面「YZES BLOCK 獨立版」捷徑與 `HKCU` 解除安裝紀錄。
- **隱藏右下角系統匣圖示**：內附 `IndependentBridge.exe`（由 `BrandedBridge.exe` 關閉系統匣圖示顯示並鎖定 SHA-256），避免與舊版右下角圖示混淆或誤按退出；另於開始功能表提供「結束 YZES BLOCK 連線助手」捷徑（`Stop-IndependentAssistant.ps1`）。
- **版本化安全升級與回滾（`Upgrade-Independent.ps1`）**：安裝新版時會檢查 `HKCU` 與 `HKLM` 舊獨立版紀錄、攔截執行中的 `NKNUBLOCK` 程序與異常符號連結，先移除舊版再保留使用者作品；若舊版置換失敗則自動清理新寫入檔案並中止安裝。
- **按需檢查 CH340／CH341 驅動（`Check-IndependentDriver.ps1`）**：掃描 `%WINDIR%\INF\oem*.inf` 實際裝置模型項目（排除註解與 `ExcludeFromSelect`）；找不到驅動時才詢問是否提權透過 `pnputil.exe` 安裝內附 `CH341.zip`。驅動未完成不影響主程式安裝與離線開啟。
- **舊版 NKNUBLOCK 移除引導（`Offer-LegacyRemoval.ps1`）**：自動區分「單純原版 4.0.2 MSI」、「與全機版 YZES BLOCK 共用」與「其他手動安裝版本」，提醒先備份 `.sb3` 作品後再決定是否移除舊版。
- **內附中文 OLED 韌體**：同樣包含 `YZES-Setup\YZES5016B.hex` 與 `RunFirmware.ps1`，教師工具一鍵韌體更新行為與全機版一致。

### 2. 前端與積木面板整理
- **隱藏舊連線狀態積木**：工具箱隱藏原版 `GetWifiStatus` 回報積木，保留底層定義以相容既有作品。
- **精簡 AI 積木面板**：隱藏工具箱中的「模型已就緒？」（`classroomAI_ready`）積木（模型載入與測試統一由舞台上方 AI 面板引導），舊作品中的積木仍正常運作。
- **攝影機畫面水平鏡像**：舞台攝影機圖層（`#nknu-camera`）與 AI 測試預覽視窗（`#yzes-ai-preview video`）統一採用水平鏡像顯示，符合學生面對鏡頭的操作直覺。

### 3. 建置、測試與專案維護補齊
- `package.json` 新增 `npm run package:independent` 打包指令。
- `scripts/test-installers.mjs` 納入 `independent-upgrade-mock.ps1`（涵蓋 7 種升級與阻擋情境），並於缺少 `pwsh` 時提供明確安裝提示。
- 新增 `test/independent-package.test.js`，於 `npm test` 自動核對獨立版橋接程式雜湊、NSIS 回滾與腳本清單，以及所有隨附 Windows PowerShell 5.1 腳本的 UTF-8 BOM／純 ASCII 編碼規範。

## 驗證界線

- Node.js 單元測試（70 項）、AVR 模擬器韌體比對（71 項共用指令 + `S 60` 點陣）、Playwright 瀏覽器端到端回歸測試通過。
- 獨立版與全機版 NSIS 安裝檔（`0.2.18`）及 ZIP 套件均通過原版 MSI、前端 manifest、Bridge 雜湊與 PE 結構核對。
- **仍待實機與實板驗收**：
  - 本機未安裝 PowerShell 7（`pwsh`），請在具備 `pwsh` 的環境補跑 `npm run test:installer`。
  - Windows 10／11 實機上的獨立版安裝／升級／移除、UAC 驅動提權、舊版移除引導與未簽章執行提示仍待實測。
  - `YZES5016B.hex` 中文 OLED 韌體仍需先在**單片實體 5016B** 上依 `firmware/README.md` 逐項驗收後再批次更新。

發行包：
- 獨立安裝版：`dist/YZES-BLOCK-Independent-Setup-0.2.18.exe`
- 全機管理員版：`dist/YZES-BLOCK-Setup-0.2.18.exe`
- 前端覆蓋套件：`dist/5016B-Classroom-0.2.18.zip`
（SHA-256 見 `dist/` 同名 `.sha256` 檔）
