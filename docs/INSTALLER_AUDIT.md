# YZES BLOCK 安裝檔檢查（2026-10-14）

## 統一管理更新

- 保留初次安裝來源；借用原版時提供還原／完整移除選項，預設還原；全新安裝則完整移除。
- ShellIntegration.ps1 核對捷徑實際目標後才備份、移除，並保存雜湊。範圍為公共及執行安裝帳號的桌面、開始功能表。
- 介面、捷徑及 YZES 解除安裝器建立後才隱藏原版 MSI 項目，不刪除 MSI 註冊。登錄失敗會復原本次移除的捷徑與先前顯示狀態。
- 管理入口整合成功前保留前端 checkpoint；整合失敗復原前端與 manifest。再次執行 preflight 會先處理未完成 checkpoint。
- 原版 MSI Shortcut 表確認只有一個非 advertised 桌面捷徑，target 為 [#NKNUBLOCK.exe]；無 RemoveFile 表。完整移除使用原版 MSI，不遞迴刪除安裝目錄。
- 新增 12 項 shell 交易測試（登錄介面替身與真實暫存檔）、6 項 checkpoint 測試，連同原有 33 項共 51 項通過。
- Windows COM、真實登錄檔、解除安裝選項畫面與 MSI 執行仍待 Windows 10／11 實機驗收。

## 結論

單一 EXE 已重新建置及核對。三種安裝分流與前端檔案部署測試通過，但尚未有 Windows 10／11 實機執行證據，因此不標記為正式環境完全驗收。

| 流程 | 本次證據 | 尚待 Windows 實機確認 |
|---|---|---|
| 全新安裝 | 空目錄分流、runtime 歸屬、損壞套件阻擋、EXE 內嵌完整原版 MSI 核對通過 | UAC、原版 MSI、自動啟動所需權限、捷徑 |
| 原版 4.0.2 轉換 | 登錄資料輸入與手選目錄分流；實際原版檔案套用完整 overlay 並逐檔核對 | 真實 Windows 登錄檔偵測與原版 Bridge 啟動 |
| YZES 更新 | 自動分流、備份、更新讀回、寫入錯誤 rollback、保留作品／runtime、重裝同版通過 | Windows 檔案鎖與 PowerShell 5.1 真實行為 |
| 解除安裝 | 原版還原讀回、名單不一致阻擋、模擬鎖檔時停止、runtime 歸屬判斷通過 | Windows MSI 移除、解除安裝登錄及捷徑移除 |
| USB 驅動 | 原版驅動 ZIP 雜湊鎖定、失敗／重啟分支已檢查 | Win10／11 接受驅動簽章、COM 埠、5016B 實板 |

## 本次修正

- 新安裝先核對整份套件，損壞來源不再進入備份／覆寫流程。
- 解除安裝先比對移除清單與安裝 manifest，再修改檔案；鎖檔不再被忽略，還原原版後再核對雜湊。
- 安裝／解除安裝使用同一個全域互斥鎖，防止兩個安裝流程同時更動檔案（NSIS 已編譯，Windows mutex 行為待實測）。
- 完整安裝在前端部署前持久保存 runtime 歸屬，以便中斷後重試不會誤判成借用的原版。
- 建立捷徑、移除工具及登錄資訊失敗時會停止，不再直接顯示全部完成。
- 分流邏輯獨立成可測試函式，涵蓋新裝、原版、已有客製版、舊整合版、殘留登錄、多份安裝及中斷後重試。

## 實際執行

- macOS PowerShell 7.4.6：`test/installer-update.ps1`，33 項 PASS。
- 真實原版 index.html／lib.min.js／NKNUBLOCK.exe + dist/APP 完整套件：轉換、再次更新、還原三項 PASS，逐檔核對 manifest；測試作品與 runtime 雜湊保持不變。
- 五個 PowerShell 安裝／部署腳本 AST 語法解析通過。
- NSIS 3.13 編譯通過；Windows PE 格式、原 MSI 雜湊、EXE 內嵌 MSI 逐位元組讀回驗證通過。
- Windows MSI／UAC／driver／registry 並未在 macOS 被執行或模擬成通過。

## 支援範圍

Windows 10 x86／x64、Windows 11 x64 為目標平台，ARM64 不支援。原版自動轉換目前限未修改的 NKNUBLOCK 4.0.2；其他版本會停止。USB 驅動沿用原廠 3.4.2014.08，尚未驗證現代 Windows 驅動簽章／記憶體完整性相容性。EXE 尚未數位簽署。

正式部署前，需分別在 Windows 10、Windows 11 做三種狀態的新裝／更新／移除測試，並以標準學生帳號開啟編輯器、接入 5016B、確認 RGB 控制及攝影機 AI 辨識。

## 一鍵韌體更新

- 連線讀取 G 10／G 1；USB COM 格式與板型代碼 5 通過後才提供確認按鈕。已知接受版本為 Arduino:3.1.0／Arduino:4.0.2；未知板型及 Wi-Fi 不會自動燒錄。
- 使用原版 FLASHNANO 與內附 NKNUNano.hex；安裝時核對 HEX SHA256，備份並替換原本會 pause 的 FlashNANO.bat；解除安裝時還原原腳本。
- 原版 bridge 即使 flash 例外也可能回 ACK，因此必須重新連線並讀回 Arduino:3.1.0 與板型 5 才顯示完成。這是版本／板型讀回驗證，不是全部硬體功能驗收。
- 更新中暫停狀態輪詢、禁止重複更新及連線切換、阻擋頁面鍵盤操作與 Escape、顯示離頁提醒。無法阻止作業系統強制關閉或實體拔線；畫面持續提醒勿拔 USB、按重設鍵、關閉視窗／重新整理／關機。
- 通訊失敗造成燒錄結果未知時保持鎖定，不自動再次燒錄。成功後不啟動綠旗。
- 31 項 JavaScript 測試通過；Chrome 1920×1080 模擬 bridge 流程確認未確認不燒錄、只燒錄一次、Escape 不關閉、重新連線驗證與維持積木停止。
- PowerShell 暫存檔測試確認 FlashNANO 腳本安裝、重複安裝、原版還原雜湊一致；未執行 avrdude。
- 尚未在 Windows 10／11 搭配實體 5016B 燒錄驗收。
