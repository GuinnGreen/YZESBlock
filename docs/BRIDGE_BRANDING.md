# 連線助手品牌修改

來源限定 `research/nknublock/payload/NKNUBLOCK.exe`，SHA-256：
`17ef4b7c37440a9c53ffdadcd7de653a9aa08badd4bd5125d1de423fe89f770c`。

建置使用 PowerShell 7、Mono.Cecil 0.11.6（NuGet 的 lib/netstandard2.0/Mono.Cecil.dll），以及 Python pefile。Cecil 只用於建置，不需安裝到學生電腦。

依序執行：

```
pwsh -NoProfile -File scripts/brand-bridge.ps1 -CecilPath /absolute/path/Mono.Cecil.dll
python3 scripts/brand-bridge-icons.py
pwsh -NoProfile -File test/bridge-il.ps1 -CecilPath /absolute/path/Mono.Cecil.dll
```

輸出 `installer/BrandedBridge.exe` 與 `bridge-branding.json`。程式 IL 改動僅為 Form1 品牌、圖示、開啟編輯器與結束保護，並更新組件標題；傳輸、編譯與燒錄方法維持原樣。桌面及系統匣都使用 installer/yzes-block.ico。原版授權及相容用的程式檔名、組件名稱、單一執行個體識別保留。

Installer 在前端與系統整合成功之前保留 NKNUBLOCK.exe 及支援檔案的交易備份。首次品牌修改備份原程式到 YZES-Setup/Bridge.original.exe；更新核對目前受管理雜湊；原版整合的解除安裝先還原原程式。原版自有安裝與本產品完整安裝的移除所有權沿用既有機制。

結束保護讀取 APP/classroom-flash-status.json，只在不存在紀錄或狀態為 finished 時允許使用者確認；未完成／無法讀取則拒絕。狀態卡在 running 時需老師透過介面重新查詢，不會自行再燒錄。此檢查不能阻止 Windows 強制終止、斷電或工作管理員結束程序。

IL 與資源校驗不等於 Windows 實際啟動驗證；目前未在 Windows 執行修改後程式。
