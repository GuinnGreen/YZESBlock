# YZESBlock 支援 Quno 實作計畫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 連上 Quno 時自動切換成 Quno 積木，同步模式與離線燒入模式都能用，5016B 行為不變。

**Architecture:** 兩種板子燒同一份 YZES 韌體，以 EEPROM 920 板型代碼（5＝5016B、6＝Quno）區分。JS 端 `inspectFirmware` 回報板型，`Board` 依板型送指令，新增 `quno` 擴充分類並依板型過濾 toolbox；韌體新增帶腳位參數的 VM 指令供離線模式使用。

**Tech Stack:** 原生 ES modules、scratch-gui 5.3、node:test、avr8js（韌體模擬測試）、arduino-cli（重編 `firmware/YZES5016B.hex`）。

**Spec:** `docs/superpowers/specs/2026-12-17-quno-board-support-design.md`

## Global Constraints

- 板型代碼：`5`＝5016B、`6`＝Quno，存 EEPROM 位址 `920`；`0`／`255` 視為未設定。
- Quno 腳位：左鍵 D2、右鍵 D4（讀法 `G 12 腳 1`，按下＝1）；RGB **D10 紅、D9 綠、D11 藍**；蜂鳴器 D3；超音波 Trig 14（A0）、Echo 15（A1）；伺服預設 D6。
- **任何 Quno 路徑都不得送出會把 D2 或 D4 設為輸出的指令**（`S 11 2|4`、`S 13 2|4`、`S 21 2|4`、`S 31/47/50 2|4`、`S 90 2 …`、`S 90 4 …`）。
- 5016B 的既有 opcode、既有韌體指令與 VM 指令編號語意都不可改；`npm test`、`npm run test:firmware` 必須全過。
- 韌體版本字串維持 `Arduino:3.1.0`；新 VM 指令以能力編號 `72` 宣告。
- 不搬入任何 Qblock／廣達程式碼。

## Review Focus

1. Quno 連線中按綠旗旁的「停止」→ 只送 Quno 安全停止指令，不碰 D2／D4（Task 2 測試）。
2. 作品含 5016B 積木、連的是 Quno（或反之）→ 同步模式不送任何硬體指令並提示；離線燒入整支拒絕（Task 3、Task 5 測試）。
3. Quno 做「更新韌體」（非首次設定）→ 燒完板型仍是 6，不被寫成 5（Task 1 測試）。
4. 同一個分頁先接 5016B、拔掉、改接 Quno → 積木分類跟著換（Task 3 測試＋Task 7 實機）。
5. 超音波偶發 244 cm 雜訊、無回波 0 → 回報 `NO_ECHO_CM`，「距離 < 20」不誤觸發（Task 2 測試）。

---

### Task 1: 板型判斷與首次設定寫入代碼

**Files:**
- Modify: `src/firmware.js`（`inspectFirmware`）
- Modify: `src/transport/board-session.js`（`autoConnect` :158、`flashFirmware` :188-230）
- Test: `test/firmware.test.js`、`test/standalone.test.js`（若有引用 `board5016B`）

**Interfaces:**
- Produces: `inspectFirmware(version, caps)` 回傳物件新增 `board: '5016B' | 'quno' | null`、`boardQuno: boolean`；`compatible` ＝ `board !== null && accepted.has(version)`；`reason` 在代碼 6 時為 `'confirmed'`，`message` 依板型（「控制板回報 Quno 板型代碼 6。」）。
- Produces: `BoardSession.flashFirmware({portId, initialize, boardType = '5016B', onProgress})`：`initialize` 時寫入 `S 32 920 5|6` 並讀回比對；非 `initialize` 時，燒錄前記下 `info.board`，燒錄後讀回必須相同，否則丟出 `Error('燒錄後板型與燒錄前不同')`。
- Produces: `autoConnect` 回傳的 `info.board` 供 Task 3 使用；`matches` 判斷改為 `info?.board`。

- [ ] **Step 1: 寫失敗測試** `test/firmware.test.js`：
  - `inspectFirmware('Arduino:3.1.0', '10,11,70:6')` → `board === 'quno'`、`boardQuno === true`、`board5016B === false`、`compatible === true`。
  - 同上代碼 `5` → `board === '5016B'`；代碼 `255` → `board === null`、`reason === 'unset'`、`compatible === false`；代碼 `7` → `board === null`、`reason === 'other'`。
  - 以假 transport（沿用 `test/stk500-transport.test.js` 的假 port 寫法）測 `flashFirmware({initialize:true, boardType:'quno'})` 送出 `S 32 920 6`；非 initialize、燒前 `G 1` 回 `:6` → 燒後也回 `:6` 時成功、回 `:5` 時 reject。
- [ ] **Step 2: 執行** `node --test test/firmware.test.js` → 新測試 FAIL。
- [ ] **Step 3: 實作** 上列介面。
- [ ] **Step 4: 執行** `npm test` → 全部 PASS（原 83 個不退步）。
- [ ] **Step 5: Commit** `feat: recognise Quno board tag 6 and keep board tag across firmware updates`

### Task 2: Board 依板型送指令（含安全停止）

**Files:**
- Modify: `src/board.js`
- Test: `test/hardware.test.js`

**Interfaces:**
- Consumes: 無（純 `Board`）。
- Produces: `board.boardType`（`'5016B'` 預設 | `'quno'`），以及以下方法（皆經 `this.run()`，參數非法時 `throw Error`）：
  - `qunoButton(side: 'left'|'right') → Promise<boolean>`：`G 12 2 1`／`G 12 4 1`，`1`→true、`0`→false、其他→`Error('無法取得有效讀值')`。
  - `qunoRGB(r, g, b)`：0–255 夾值後依序送 `S 13 10 r`、`S 13 9 g`、`S 13 11 b`。
  - `qunoTone(note)`、`qunoBeep(note, seconds)`、`qunoSilence()`：同 5016B 的 `tone/beep/silence` 時序與 `buzzerEpoch` 規則，但送 `S 47 3 freq`，停止送 `S 31 3 0 0`（不可用 `S 50`，它會把腳拉高）。
  - `qunoDistance() → Promise<number>`：`G 91 14 15`；`n <= 0` 或 `n >= 200` 回 `NO_ECHO_CM`。
  - `qunoServo(pin, angle)`：`pin ∈ QUNO_SERVO_PINS`，送 `S 21 pin angle`（0–180 夾值）。
  - `pinWrite(pin, level)`／`pinRead(pin)`／`analogPinRead(pin)`／`pwmWrite(pin, value)`：腳位必須在對應白名單，送 `S 11`／`G 12 pin 1`／`G 14`／`S 13`。
  - 匯出白名單常數：`QUNO_OUTPUT_PINS = [5,6,7,8,12,13,16,17,18,19]`、`QUNO_INPUT_PINS = QUNO_OUTPUT_PINS`、`QUNO_ANALOG_PINS = [14,15,16,17,18,19]`、`QUNO_PWM_PINS = [5,6]`、`QUNO_SERVO_PINS = [5,6,7,8,12,13]`。
  - `stop()`：`boardType === 'quno'` 時送 `S 31 3 0 0`、`S 13 10 0`、`S 13 9 0`、`S 13 11 0`；否則維持原本 `S 90 2 3 0`、`S 50 8`。

- [ ] **Step 1: 寫失敗測試**（沿用檔內假 request 寫法）：
  - `qunoRGB(255,0,128)` 指令序列 `['S 13 10 255','S 13 9 0','S 13 11 128']`。
  - `qunoButton('left')` 收 `'1'` → `true`；送出 `G 12 2 1`。
  - `qunoDistance()` 收 `'244.75'` → `NO_ECHO_CM`；收 `'0.00'` → `NO_ECHO_CM`；收 `'57.49'` → `57.49`。
  - `pinWrite(2,1)`、`pwmWrite(9,10)`、`qunoServo(4,90)` 皆 reject 且未送任何 `S` 指令。
  - **安全**：`boardType='quno'` 後呼叫 `stop()`，送出的每條指令都不符合 `/^S (11|13|21|31|47|50|90) [24]\b/`，且不含 `S 90`、`S 50`。
  - `boardType` 預設 `stop()` 仍送 `['S 90 2 3 0','S 50 8']`（既有測試不改）。
- [ ] **Step 2: 執行** `node --test test/hardware.test.js` → FAIL。
- [ ] **Step 3: 實作**。
- [ ] **Step 4: 執行** `npm test` → PASS。
- [ ] **Step 5: Commit** `feat: Quno board commands with safe stop that never drives D2/D4`

### Task 3: Quno 積木分類與依板型切換 toolbox

**Files:**
- Modify: `src/extensions.js`（新增 `quno` 擴充、`qunoGroups`、`labelQunoXML`；5016B 積木加板型檢查）
- Modify: `src/main.js`（`getBlocksXML` 過濾、`app.setBoardType`、連線流程與通知文字）
- Modify: `src/theme.js`（`palette.quno`，與 `classroom5016` 同色系）
- Test: `test/ux-regressions.test.js` 或新檔 `test/quno-extension.test.js`

**Interfaces:**
- Consumes: Task 1 `info.board`；Task 2 的 `board.qunoXxx`、`pinXxx`、白名單常數。
- Produces: 擴充 id `quno`、名稱「Quno」，opcode（前綴 `quno_`）：`button`（Boolean，`SIDE` 選單 左鍵（紅）/右鍵（藍））、`rgb`（R/G/B，預設 255/0/0）、`rgbOff`、`beep`（NOTE、SECONDS 0.5）、`tone`、`silence`、`distance`（reporter）、`servo`（PIN 預設 6、ANGLE 90）、`pinWrite`（PIN 預設 13、LEVEL 高/低）、`pinRead`（Boolean，PIN 預設 13）、`analogRead`（PIN 預設 A2）、`pwmWrite`（PIN 預設 5、VALUE 0）。所有腳位選單 `acceptReporters: false`（Task 5 依賴腳位為常數）。
- Produces: `app.setBoardType(type: '5016B'|'quno')`：設 `app.board.boardType`、寫 `localStorage['yzesblock.boardType']`、觸發 toolbox 重建（`vm.extensionManager.refreshBlocks()`；若 scratch-gui 未因此重繪，改發 `vm.runtime.emit('BLOCKSINFO_UPDATE', …)`，以瀏覽器實測為準）。啟動時讀 localStorage，預設 `'5016B'`；模擬器模式一律 `'5016B'`。
- Produces: `getBlocksXML` 只回傳目前板型的電控分類（`classroom5016` 或 `quno`），其餘分類不變。
- 板型不符時：5016B 積木在 `boardType==='quno'`、或 Quno 積木在 `'5016B'` 時，不送指令，`throw Error('這是 Quno 的積木，目前連的是 5016B')`（反向字樣對調），由既有 `protect()` 停止執行緒並提示。
- 積木 tooltip（或分組標籤下方說明）：「蜂鳴器發聲時藍燈可能無法調光；使用伺服後紅、綠燈可能無法調光」。

- [ ] **Step 1: 寫失敗測試**：
  - `extensions(app)` 回傳含 id `quno` 的擴充；`quno_pinWrite` 的 PIN 選單值集合等於 `QUNO_OUTPUT_PINS`（A2–A5 以 16–19 表示、文字顯示 A2–A5），且不含 2、3、4、9、10、11、14、15、0、1。
  - 假 board 的 `boardType='5016B'` 時執行 `quno.rgb` → 未呼叫 `board.qunoRGB`，丟出含「Quno 的積木」的錯誤；反向亦然。
  - `getBlocksXML` 包裝：`boardType='quno'` 時結果不含 `classroom5016`、含 `quno`；反之亦然。
- [ ] **Step 2: 執行** → FAIL。
- [ ] **Step 3: 實作**；`connectUSB`／`selectNewUSBPort`／`flashUSBBoard` 成功後呼叫 `app.setBoardType(info.board)`，通知改為「已連接 Quno（…）」／「已連接 5016B（…）」。
- [ ] **Step 4: 執行** `npm test` 與 `npm run build` → PASS。
- [ ] **Step 5: Commit** `feat: Quno block category that replaces 5016B blocks when a Quno is connected`

### Task 4: 韌體新增帶腳位的 VM 指令與板型感知停止

**Files:**
- Modify: `firmware/YZES5016B/YZES5016B.ino`
- Modify: `firmware/YZES5016B.hex`（重編產物）、`firmware/README.md`（SHA-256、能力清單補 `70`、`72`）
- Modify: `src/standalone-compiler.js`（只加 `OP` 常數）
- Test: `test/firmware/`（沿用 `sim.mjs`）、`test/standalone.test.js`

**Interfaces:**
- Produces（VM 指令；腳位為緊接的 1 byte 立即值，數值從堆疊取）：
  - `PIN_WRITE 0x50 pin`：pop v；`pinMode OUTPUT`、`digitalWrite(v != 0)`
  - `PIN_READ 0x51 pin pullup`：`pullup==0` → `INPUT`、push `digitalRead`；`pullup==1` → `INPUT_PULLUP`、push 反相值
  - `ANALOG_READ 0x52 pin`：push `analogRead(pin)`
  - `PWM_WRITE 0x53 pin`：pop v；`analogWrite(pin, constrain(v,0,255))`
  - `TONE_PIN 0x54 pin`：pop freq；>0 `tone(pin,freq)`，否則 `noTone(pin)`
  - `SILENCE_PIN 0x55 pin`：`noTone(pin)`（腳位保持低電位）
  - `BEEP_PIN 0x56 pin`：同 `0x37 BEEP` 語意（pop 毫秒、pop 頻率），但作用在 `pin`，並記住該腳供 `vmStop` 靜音
  - `SERVO_PIN 0x57 pin`：pop angle；`setServoPin(pin, angle)`
  - `READ_DIST_PINS 0x58 trig echo`：push `echoMicros(trig, echo)/57.0`（無回波為 0）
- Produces: 能力清單加 `72`；`vmStop(quiet)` 讀 `EEPROM.read(920)`：`== 6` 時只做 `noTone(3)`、`analogWrite(9|10|11, 0)`，不呼叫 `setMotorPins`、不碰 D2／D4／D8；其他代碼維持原行為。
- 新 `OP` 常數名稱與上表相同（`OP.PIN_WRITE` …）。

- [ ] **Step 1: 安裝建置工具**：`brew install arduino-cli && arduino-cli core install arduino:avr`；失敗（網路受限）時停下回報，不改用其他編譯器。
- [ ] **Step 2: 寫失敗測試**（avr8js）：新增 `test/firmware/vm-pins.test.mjs`（或併入既有 compare 流程）：以 `sim.mjs` 載入 hex、寫入 VM 程式 `PUSH 1, PIN_WRITE 13, HALT` → D13 為高；`PIN_READ 2 0` 在 D2 外部拉高時 push 1；EEPROM 920 設 6 後送 `S 71 0` → D2 的 DDR 位元仍為輸入。
- [ ] **Step 3: 執行** → FAIL（舊 hex 不認得新指令）。
- [ ] **Step 4: 實作 .ino、重編**：`npm run build:firmware`，更新 README 的 SHA-256。
- [ ] **Step 5: 執行** `npm run build && npm run preview`（背景）後 `npm run test:firmware`、`npm test` → 全部 PASS（原有 70 多項比對不退步）。
- [ ] **Step 6: Commit** `feat(firmware): pin-addressed VM ops and board-aware vmStop for Quno`

### Task 5: 離線編譯器支援 Quno 積木

**Files:**
- Modify: `src/standalone-compiler.js`
- Modify: 呼叫 `compileStandaloneTargets` 的地方（`src/ui.js` 燒錄獨立執行流程）傳入板型
- Test: `test/standalone.test.js`

**Interfaces:**
- Consumes: Task 3 opcode 與欄位名；Task 4 `OP` 常數。
- Produces: `compileStandaloneTargets(targets, {autoRun = true, board = '5016B'})`；`board==='quno'` 時：
  - `quno_rgb` → 依序 `R`→`PWM_WRITE 10`、`G`→`PWM_WRITE 9`、`B`→`PWM_WRITE 11`；`quno_rgbOff` → 三腳寫 0。
  - `quno_button` → `PIN_READ (2|4) 0`；`quno_pinRead` → `PIN_READ pin 0`；`quno_analogRead` → `ANALOG_READ pin`；`quno_distance` → `READ_DIST_PINS 14 15`。
  - `quno_beep`／`tone`／`silence` → `BEEP_PIN 3`／`TONE_PIN 3`／`SILENCE_PIN 3`；`quno_servo` → `SERVO_PIN pin`；`quno_pinWrite` → `PIN_WRITE pin`；`quno_pwmWrite` → `PWM_WRITE pin`。
  - 腳位從欄位值取常數；不在 Task 2 白名單內 → `errors` 加「Quno 積木的腳位不正確」。
  - 遇到 `classroom5016_` 積木（`board==='quno'`）或 `quno_` 積木（`board==='5016B'`）→ `errors` 加「作品含有 5016B 的積木，無法燒進 Quno：<中文積木名>」（反向對調），`ok === false`。
- 板上韌體能力清單沒有 `72` 時，Quno 的燒錄獨立執行沿用現有「需先升級韌體」提示（`app.standaloneVmCapable` 改為 Quno 需 `70` 與 `72` 皆有）。

- [ ] **Step 1: 寫失敗測試**：Quno 綠旗程式「重複無限次｛如果 左鍵被按下 則 RGB 255,0,0 否則 RGB 關｝」→ `ok`、位元組碼含 `[0x51,2,0]` 與 `[0x53,10]`；同作品以 `board:'5016B'` 編譯 → `ok===false` 且錯誤含「Quno 的積木」；5016B 範例以 `board:'quno'` 編譯 → `ok===false`。
- [ ] **Step 2: 執行** → FAIL。
- [ ] **Step 3: 實作**。
- [ ] **Step 4: 執行** `npm test` → PASS。
- [ ] **Step 5: Commit** `feat: compile Quno blocks for standalone mode and refuse cross-board projects`

### Task 6: 首次設定選板型與介面文字

**Files:**
- Modify: `src/ui.js`（初始化燒錄對話框、狀態列文字 :393、獨立執行提示 :433-509、教師診斷 :563）
- Modify: `src/main.js`（`flashUSBBoard` 傳 `boardType`）
- Test: `test/ux-regressions.test.js`

**Interfaces:**
- Consumes: Task 1 `flashFirmware({boardType})`、Task 3 `app.setBoardType`。
- Produces: 初始化燒錄前出現選項「5016B（億載）」／「Quno（廣達游於智）」；選到的連接埠 `info.usbVendorId === 0x2341` 時預選 Quno，否則預選 5016B。說明文字：「會蓋掉板子現有程式；之後要回 Qblock，在 Qblock 按『燒錄即時模式韌體』即可。」狀態列顯示「USB 已連線（Quno · …）」。

- [ ] **Step 1: 寫失敗測試**：以 DOM 假物件（沿用該測試檔既有手法）確認初始化流程呼叫 `flashUSBBoard` 時帶入使用者選的 `boardType`；vendor `0x2341` 時預設值為 `'quno'`。
- [ ] **Step 2: 執行** → FAIL。
- [ ] **Step 3: 實作**。
- [ ] **Step 4: 執行** `npm test`、`npm run build` → PASS。
- [ ] **Step 5: Commit** `feat: choose 5016B or Quno during first-time setup`

### Task 7: 瀏覽器與實機驗收

**Files:**
- Modify: `test/browser-yzesblock.mjs`（加一項：localStorage 設 `quno` 後 toolbox 有「Quno」、無「電控板」）
- Create: `docs/QUNO.md`（老師用：腳位表、首次設定步驟、回到 Qblock 的方法、已知限制）

- [ ] **Step 1:** `npm run build && npm run preview`（背景），`npm run test:browser` → PASS。
- [ ] **Step 2: 實機（使用者的 Quno，需使用者在 Chrome 操作）**：首次設定選 Quno → 燒錄成功、代碼 6；積木分類變成 Quno；同步模式逐一跑 12 個積木；按「停止」後按左鍵不異常；離線燒入「左鍵→紅燈、右鍵→嗶、距離 <20 → 伺服 0°，否則 90°」，拔 USB 改接行動電源仍執行。
- [ ] **Step 3: 實機（5016B，若手邊有）**：更新韌體後跑一輪既有積木與離線燒入，確認沒退步；沒有 5016B 時在 PR 說明中標註未實測。
- [ ] **Step 4: Commit** `docs: Quno teacher guide and browser test`
- [ ] **Step 5:** 推送與開 PR **先問使用者**（對外動作）；PR 前在 repo 開 issue 說明多板方向。
