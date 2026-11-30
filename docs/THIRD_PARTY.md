# 第三方開源元件來源與授權（YZESBlock 1.0）

YZESBlock 1.0 完全由開源元件與自製程式碼建置，不包含任何未開源之第三方專屬執行檔。

| 元件 | 用途 | 授權條款 |
|---|---|---|
| `scratch-gui` / `scratch-vm` / `scratch-render` / `scratch-paint` / `scratch-audio` / `scratch-storage` | Scratch 3 視覺化積木編輯器核心、舞台渲染與離線素材格式 | AGPL-3.0-only (Scratch Foundation) |
| `scratch-blocks` | 積木工作區與工具箱引擎 | Apache-2.0 |
| `@tensorflow/tfjs` (`4.22.0`) | 瀏覽器 WebGL 機器學習推論引擎 | Apache-2.0 |
| `@tensorflow-models/posenet` (`2.2.2`) & `vendor/posenet` | 離線人體姿勢特徵擷取模型與預訓練權重 | Apache-2.0 |
| `@tensorflow-models/speech-commands` (`0.5.4`) | 瀏覽器麥克風 FFT 聲音分類推論 | Apache-2.0 |
| `jszip` | `.sb3` 作品與 Teachable Machine 模型 ZIP 讀寫 | MIT / GPL-3.0 |
| `react` / `react-dom` / `redux` | 前端使用者介面狀態與元件渲染 | MIT |
| `tauri` / `serialport-rs`（`src-tauri/` 選用桌面殼層） | 跨平台輕量桌面封裝與原生 USB 串列埠橋接 | Apache-2.0 / MIT / MPL-2.0 |
| Arduino AVR Core / `LedControl` / `SSD1306Ascii` / `light_ws2812`（韌體編譯期） | 編譯 [YZES5016B.ino](../firmware/YZES5016B/YZES5016B.ino) 韌體使用 | LGPL-2.1+ / GPL-3.0+ / MIT |

完整 Apache-2.0 與 JSZip 授權條款見 [docs/licenses/](licenses/)。
