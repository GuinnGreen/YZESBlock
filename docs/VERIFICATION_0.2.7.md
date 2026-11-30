# 0.2.7 驗證紀錄

2026-10-20，macOS 本機。

- `npm test`：57/57 通過，新增取消替換保留原模型、丟棄晚到候選模型、網路取消、OLED 截斷提示。
- `npm run test:installer`：84 個 PASS，涵蓋全新／原版／既有 YZES 部署判斷、作品保留、受管理連線助手升級、外部修改拒絕、備份核對、移除還原、Bridge 與支援檔案回滾、燒錄啟動器。
- `npm run test:browser`：完整串列通過。修正教師入口後，覆蓋原版編輯器、影像／聲音／姿勢模型、SB3 模型讀回、首次設定、燒錄復原、無自動恢復積木、USB 自動辨識、AI 試用與範例。
- 最後 ZIP 載入階段與狀態文字調整後，另重跑 `test/browser-ai-student-flow.mjs`、`test/browser-ux-regressions.mjs` 通過。
- `npm run test:firmware-launch`：實際 PowerShell 子程序搭配替身燒錄工具通過，含空白路徑、早期雜湊失敗與缺少工具。
- `test/bridge-il.ps1`：462 個原有功能方法不變；品牌、開啟編輯器、退出確認與關閉防護存在。
- `test/bridge-icons.py`：7 個 Windows 原生圖示尺寸逐位元等於學校 ICO，品牌程式與圖示雜湊符合 manifest。
- `npm run package:windows`：NSIS 成功，EXE PE 標頭、內嵌原版 MSI 完整位元組及前端／品牌 payload 雜湊通過。

交付檔案：`dist/YZES-BLOCK-Setup-0.2.7.exe`，313,888,305 bytes。
SHA-256：`f31104bdfbc338fd3c9af9fd97b9d44eb029d3b6fcef222185a6e18b72969257`。

畫面證據：output/playwright/027-camera-retry.png、027-model-loading.png、027-recovered-flash.png、ai-flow-example.png。

限制：上述腳本測試在 macOS 執行，系統整合測試使用替身登錄／捷徑資料，瀏覽器使用模擬 Bridge 與測試攝影機。**未在 Windows 10/11 實機或 VM 啟動本次 EXE、安裝驅動、檢查實際系統匣互動或燒錄 USB 電控板。** 不把套件或 IL 校驗宣稱為 Windows 現場驗收。
