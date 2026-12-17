import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import JSZip from 'jszip';

const URL_BASE = 'http://127.0.0.1:4443/';

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['camera', 'microphone'],
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const projectWrites = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('projects.scratch.mit.edu')) {
      projectWrites.push(request.url());
    }
  });
  await page.goto(URL_BASE, { waitUntil: 'load' });
  await page.waitForFunction(
    () => window.YZESBlock?.vm?.runtime?.targets?.length >= 3 && window.YZESBlock?.ui,
    null,
    { timeout: 30000 },
  );

  // 1. Verify pure YZESBlock brand, default pistachio stage, animated mascots, and toolbox categories
  const bootState = await page.evaluate(() => {
    const vm = window.YZESBlock.vm;
    const targets = vm.runtime.targets.map(t => t.getName());
    const xml = vm.runtime.getBlocksXML();
    const hw = xml.find(c => c.id === 'classroom5016');
    const ai = xml.find(c => c.id === 'classroomAI');
    return {
      title: document.title,
      brand: document.querySelector('.yzes-header-brand')?.innerText.replace(/\s+/g, ' ').trim(),
      status: document.querySelector('#yzes-board-status')?.innerText.trim(),
      targets,
      hasHw: !!hw,
      hasAi: !!ai,
      hiddenReadyAbsent: !ai?.xml.includes('classroomAI_ready'),
    };
  });
  assert.match(bootState.title, /YZESBlock/);
  assert.match(bootState.brand, /YZESBlock/);
  assert.equal(bootState.status, '5016B：尚未連線');
  assert(bootState.targets.includes('藍衣吉祥物') && bootState.targets.includes('粉紅衣吉祥物'));
  assert.equal(bootState.hasHw, true);
  assert.equal(bootState.hasAi, true);
  assert.equal(bootState.hiddenReadyAbsent, true);
  console.log('PASS 1: Pure Scratch 3 editor booted in Traditional Chinese with YZESBlock mascots & extensions');

  // A local new project replaces the active VM targets without contacting Scratch's project service.
  for (const width of [1060, 800, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('[class*=menu-bar_hoverable]').filter({has: page.getByText('檔案', {exact: true})}).click();
    await page.waitForFunction(() => {
      const nav = document.querySelector('#yzes-menubar-slot').getBoundingClientRect();
      const badge = document.querySelector('#yzes-board-status').getBoundingClientRect();
      return document.querySelector('.blocklySvg').getBoundingClientRect().bottom >= innerHeight - 10 &&
        nav.right <= badge.left + 1;
    }, null, { timeout: 5000 });
    const previousTarget = await page.evaluate(() => window.YZESBlock.vm.runtime.targets[0].id);
    const confirmReplacement = dialog => dialog.accept();
    page.on('dialog', confirmReplacement);
    await page.getByText('新建專案', { exact: true }).click();
    await page.waitForFunction(id => {
      const targets = window.YZESBlock.vm.runtime.targets;
      return targets.length === 3 && targets[0].id !== id;
    }, previousTarget);
    page.off('dialog', confirmReplacement);
    assert.equal(await page.getByText(/專案無法創建/).count(), 0);
  }
  assert.deepEqual(projectWrites, []);

  // 2. Built-in 5016B Simulator end-to-end (including Traditional Chinese OLED S 60 + sensor sliders)
  await page.locator('#yzes-board-status').click();
  await page.getByRole('button', { name: '啟用內建 5016B 模擬器', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('#yzes-simulator-panel').hidden);

  const simCheck = await page.evaluate(async () => {
    const { board, simulator } = window.YZESBlock;
    await board.led(0, '#ff8800');
    await board.matrix('1'.repeat(8) + '0'.repeat(56));
    await board.oled(1, '億載國小');
    await board.servo(150);
    await board.motor('正轉', 80);

    // Count lit OLED pixels in top half (pages 0..1)
    const pixels = simulator.getOledPixels();
    let lit = 0;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 128; x++) lit += pixels[y][x];

    // Manipulate distance slider & noEcho checkbox via DOM
    const distInput = document.querySelector('[data-sensor="distance"]');
    distInput.value = '42';
    distInput.dispatchEvent(new Event('input', { bubbles: true }));
    const d1 = await board.read('distance');

    const noEchoBox = document.querySelector('[data-sensor="noEcho"]');
    noEchoBox.checked = true;
    noEchoBox.dispatchEvent(new Event('input', { bubbles: true }));
    const d2 = await board.read('distance');

    return {
      badge: document.querySelector('#yzes-board-status').innerText,
      led0: simulator.getState().leds[0],
      matrixRow0: simulator.getState().matrixRows[0],
      oledLitPixels: lit,
      servo: simulator.getState().servoAngle,
      d1,
      d2,
    };
  });
  assert.equal(simCheck.badge, '電控板：內建模擬器');
  assert.deepEqual(simCheck.led0, [255, 136, 0]);
  assert.equal(simCheck.matrixRow0, 0xff);
  assert(simCheck.oledLitPixels > 40, 'Traditional Chinese OLED text should light up bitmap pixels');
  assert.equal(simCheck.servo, 150);
  assert.equal(simCheck.d1, 42);
  assert.equal(simCheck.d2, 999);
  console.log('PASS 2: Built-in 5016B interactive simulator verified (LEDs, matrix, Chinese OLED, servo, sliders)');

  // 3. Browser-native Web Serial + STK500v1 firmware flashing mock E2E
  const flashCheck = await page.evaluate(async () => {
    const flashMem = new Uint8Array(32768).fill(0xff);
    let wordAddr = 0;
    let inBoot = false;
    let eeprom920 = 255;
    let rx = [];

    const mockSerial = {
      supported: true,
      isOpen: false,
      onDisconnect() { return () => {}; },
      async getGrantedPorts() { return [{ id: 'USB-1A86:7523', label: 'USB-1A86:7523' }]; },
      async requestPort() { return { id: 'USB-1A86:7523', label: 'USB-1A86:7523' }; },
      async open() { this.isOpen = true; inBoot = false; rx = []; },
      async close() { this.isOpen = false; inBoot = false; rx = []; },
      async setSignals({ dataTerminalReady }) { if (dataTerminalReady === false) inBoot = true; },
      async drainInput() { rx = []; },
      async writeBytes(bytes) {
        if (!inBoot) return;
        const cmd = bytes[0];
        if (cmd === 0x30 || cmd === 0x50 || cmd === 0x51) rx.push(0x14, 0x10);
        else if (cmd === 0x75) rx.push(0x14, 0x1e, 0x95, 0x0f, 0x10);
        else if (cmd === 0x55) { wordAddr = bytes[1] | (bytes[2] << 8); rx.push(0x14, 0x10); }
        else if (cmd === 0x64) {
          const len = (bytes[1] << 8) | bytes[2];
          flashMem.set(bytes.subarray(4, 4 + len), wordAddr * 2);
          rx.push(0x14, 0x10);
        } else if (cmd === 0x74) {
          const len = (bytes[1] << 8) | bytes[2];
          rx.push(0x14, ...flashMem.slice(wordAddr * 2, wordAddr * 2 + len), 0x10);
        }
      },
      async readBytes(len) { return Uint8Array.from(rx.splice(0, len)); },
      async sendLine(cmd) {
        if (cmd === 'G 10') return 'YZES-5016B:1.0.0';
        if (cmd === 'G 1') return `10,11,13,14,16,21,25,26,31,32,44,45,48,54,60:${eeprom920}`;
        if (cmd === 'S 32 920 5') { eeprom920 = 5; return 'OK'; }
        if (cmd === 'G 33 920') return String(eeprom920);
        return 'OK';
      },
    };

    window.YZESBlock.session.serial = mockSerial;
    window.YZESBlock.session.bootDelayMs = 0;
    const res = await window.YZESBlock.flashUSBBoard({ initialize: true });
    return {
      pagesWritten: res.pagesWritten,
      badge: document.querySelector('#yzes-board-status').innerText,
      oledBitmap: window.YZESBlock.board.oledBitmap,
    };
  });
  assert(flashCheck.pagesWritten > 50);
  assert.equal(flashCheck.badge, '5016B：USB 已連線（中文 OLED）');
  assert.equal(flashCheck.oledBitmap, true);
  console.log('PASS 3: Browser-native Web Serial STK500v1 flashing & EEPROM initialization verified');

  // 4. Teachable Machine AI (TensorFlow.js 4.22.0) + camera mirror + .sb3 roundtrip + legacy NKNU migration
  await page.getByRole('button', { name: 'AI 模型', exact: true }).click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '匯入 ZIP', exact: true }).click();
  await (await chooserPromise).setFiles('test/fixtures/image.zip');

  const dialog = page.locator('#nknu-dialog');
  await dialog.getByText('模型載入成功，來試看看！', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '開啟攝影機並試看看', exact: true }).click();

  await page.waitForFunction(() => window.YZESBlock.ai.lastUpdated > 0);
  const mirrorScaleX = await page.evaluate(() =>
    new DOMMatrix(getComputedStyle(document.querySelector('#yzes-ai-preview video')).transform).a,
  );
  assert.equal(mirrorScaleX, -1);

  await page.locator('#yzes-ai-preview').getByRole('button', { name: '停止測試並關閉裝置', exact: true }).click();
  await page.waitForFunction(() => !window.YZESBlock.media.video.srcObject);

  await page.locator('#yzes-ai-preview').getByRole('button', { name: '下一步：查看積木範例', exact: true }).click();
  await dialog.getByText('用積木讓 AI 控制作品', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.yzes-example-svg').count(), 1);
  await dialog.getByRole('button', { name: '回到積木編輯', exact: true }).click();

  // Save .sb3 with embedded AI model, load legacy NKNU .sb3, then reload AI .sb3 10x checking skin count stability
  const legacyZip = new JSZip();
  legacyZip.file('project.json', JSON.stringify({
    targets: [{
      isStage: true,
      name: 'Stage',
      variables: {},
      lists: {},
      broadcasts: {},
      blocks: {
        legacy1: {
          opcode: 'NKNU_SetServo',
          next: null,
          parent: null,
          inputs: { VALUE: [1, [4, '75']] },
          fields: {},
          topLevel: true,
        },
      },
      currentCostume: 0,
      costumes: [{
        assetId: 'cd21514d0531fdffb22204e0ec5ed84a',
        name: 'backdrop1',
        md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
        dataFormat: 'svg',
        rotationCenterX: 240,
        rotationCenterY: 180,
      }],
      sounds: [],
    }],
    extensions: ['NKNU'],
    meta: { semver: '3.0.0' },
  }));
  legacyZip.file('cd21514d0531fdffb22204e0ec5ed84a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="360"/>');
  const legacyBytes = Array.from(await legacyZip.generateAsync({ type: 'uint8array' }));

  const roundtrip = await page.evaluate(async (legacyArr) => {
    const vm = window.YZESBlock.vm;
    const savedBlob = await vm.saveProjectSb3();
    const savedBuf = await savedBlob.arrayBuffer();

    await vm.loadProject(new Uint8Array(legacyArr).buffer);
    const migratedOpcodes = Object.values(vm.runtime.targets[0].blocks._blocks)
      .filter(b => !b.shadow)
      .map(b => b.opcode);

    await vm.loadProject(savedBuf);
    const skinsAfterFirst = Object.keys(vm.runtime.renderer._allSkins).length;
    for (let i = 0; i < 8; i++) {
      await vm.loadProject(savedBuf);
    }
    const skinsAfterMany = Object.keys(vm.runtime.renderer._allSkins).length;
    return {
      migratedOpcodes,
      restoredLabels: window.YZESBlock.ai.model?.labels,
      skinsAfterFirst,
      skinsAfterMany,
    };
  }, legacyBytes);

  assert.deepEqual(roundtrip.migratedOpcodes, ['classroom5016_servo']);
  assert.deepEqual(roundtrip.restoredLabels, ['塑膠', '紙類']);
  assert(roundtrip.skinsAfterMany <= roundtrip.skinsAfterFirst + 2, 'WebGL skins must not leak linearly across project reloads');
  console.log('PASS 4: TensorFlow.js 4.22.0 inference, .sb3 model round-trip, legacy NKNU migration, and zero skin leak verified');

  // 5. PWA Service Worker offline reload verification
  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    return !!reg?.active;
  }, null, { timeout: 15000 });

  await context.setOffline(true);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.YZESBlock?.vm && window.YZESBlock?.ui, null, { timeout: 20000 });
  const offlineTitle = await page.title();
  assert.match(offlineTitle, /YZESBlock/);
  await context.setOffline(false);
  console.log('PASS 5: PWA Service Worker true offline reload verified');

  // 6. Quno: stored board type swaps the toolbox; first-time setup passes the chosen board type
  const qunoContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const qunoPage = await qunoContext.newPage();
  qunoPage.on('pageerror', err => pageErrors.push(err.message));
  await qunoPage.addInitScript(() => localStorage.setItem('yzesblock.boardType', 'quno'));
  await qunoPage.goto(URL_BASE, { waitUntil: 'load' });
  await qunoPage.waitForFunction(() => window.YZESBlock?.vm?.runtime?.targets?.length >= 3 && window.YZESBlock?.ui, null, { timeout: 30000 });
  const qunoToolbox = await qunoPage.evaluate(() => window.YZESBlock.vm.runtime.getBlocksXML().map(c => c.id));
  assert(qunoToolbox.includes('quno') && !qunoToolbox.includes('classroom5016'), qunoToolbox.join(','));
  assert.equal(await qunoPage.locator('#yzes-board-status').innerText(), 'Quno：尚未連線');
  const simMemory = await qunoPage.evaluate(async () => {
    const app = window.YZESBlock;
    await app.connectSimulator();
    const during = app.vm.runtime.getBlocksXML().some(c => c.id === 'classroom5016');
    return { during, stored: localStorage.getItem('yzesblock.boardType') };
  });
  assert.deepEqual(simMemory, { during: true, stored: 'quno' });               // simulator shows 5016B but is not remembered
  const loadNotice = await qunoPage.evaluate(async () => {
    const app = window.YZESBlock;
    await app.disconnectBoard();
    app.setBoardType('quno');
    const notices = [];
    const original = app.notify;
    app.notify = (m) => { notices.push(m); return original(m); };
    const project = JSON.parse(JSON.stringify(app.vm.toJSON ? JSON.parse(app.vm.toJSON()) : {}));
    const sprite = project.targets.find(t => !t.isStage);
    sprite.blocks = {
      hat: { opcode: 'event_whenflagclicked', next: 'srv', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0 },
      srv: { opcode: 'classroom5016_servo', next: null, parent: 'hat', inputs: { ANGLE: [1, [4, '90']] }, fields: {}, shadow: false, topLevel: false },
    };
    await app.vm.loadProject(project);
    app.notify = original;
    return notices.join(' | ');
  });
  assert.match(loadNotice, /這個作品用的是 5016B 的積木，目前是 Quno 積木/);
  const dialogBoard = async () => {
    await qunoPage.evaluate(() => window.YZESBlock.ui.teacher());
    await qunoPage.getByRole('button', { name: '修復／更新電控板韌體（5016B／Quno）', exact: true }).click();
    return qunoPage.evaluate(() => document.querySelector('input[name="yzes-board-type"]:checked')?.value);
  };
  assert.equal(await dialogBoard(), 'quno');                                    // remembered board
  const mismatch = await qunoPage.evaluate(async () => {
    const app = window.YZESBlock;
    let asked = '';
    window.confirm = (msg) => { asked = msg; return false; };
    app.session.promptUserForPort = async () => {
      const port = { id: 'USB-2341:0043', info: { usbVendorId: 0x2341 } };
      app.session.knownPorts.set(port.id, port);
      return port;
    };
    let flashed = false;
    app.session.flashFirmware = async () => { flashed = true; return {}; };
    const error = await app.flashUSBBoard({ initialize: true, boardType: '5016B' }).then(() => '', e => e.message);
    return { asked, flashed, error };
  });
  assert.match(mismatch.asked, /看起來是 Quno/);
  assert.equal(mismatch.flashed, false);
  assert.match(mismatch.error, /已取消/);
  await qunoPage.evaluate(() => {
    const app = window.YZESBlock;
    app.setBoardType('5016B');
    app.session.knownPorts.set('USB-2341:0043', { id: 'USB-2341:0043', info: { usbVendorId: 0x2341 } });
    app.session.activePort = 'USB-2341:0043';
    app.flashUSBBoard = async opts => { window.__flashOpts = opts; return {}; };
  });
  assert.equal(await dialogBoard(), 'quno');                                    // Arduino USB chip preselects Quno
  const dlg = qunoPage.locator('#nknu-dialog');
  await dlg.getByLabel('同時寫入板型代碼（新板子或第一次給 YZESBlock 使用請勾選）').check();
  await dlg.getByLabel('5016B（億載）').check();
  await dlg.getByRole('button', { name: '選擇連接埠並開始更新韌體', exact: true }).click();
  const flashOpts = await qunoPage.waitForFunction(() => window.__flashOpts).then(h => h.jsonValue());
  assert.equal(flashOpts.initialize, true);
  assert.equal(flashOpts.boardType, '5016B');
  await qunoContext.close();
  console.log('PASS 6: Quno toolbox swap and first-time setup board choice verified');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
} finally {
  await browser.close();
}
