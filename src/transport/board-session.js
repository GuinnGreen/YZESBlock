import { inspectFirmware, normalizeVersion, STANDARD_VERSION, BOARD_TAG_OF } from '../firmware.js';
import { flashHexImage } from './stk500.js';

// BoardSession routes commands directly in-process to either a physical SerialTransport
// (Web Serial / Tauri) or the built-in SimulatorTransport without any external localhost bridge.
export class BoardSession {
  constructor({
    serialTransport,
    simulatorTransport,
    firmwareHex = '',
    firmwareSha256 = null,
    bootDelayMs = 1800,
    sleep = ms => new Promise(r => setTimeout(r, ms)),
  }) {
    this.serial = serialTransport;
    this.simulator = simulatorTransport;
    this.firmwareHex = firmwareHex;
    this.firmwareSha256 = firmwareSha256;
    this.bootDelayMs = bootDelayMs;
    this.sleep = sleep;

    this.mode = 'disconnected'; // 'disconnected' | 'physical' | 'simulator'
    this.activePort = null;
    this.knownPorts = new Map();
    this.onStateChange = () => {};

    this.serial?.onDisconnect?.(() => {
      if (this.mode === 'physical') {
        this.mode = 'disconnected';
        this.activePort = null;
        this.onStateChange({mode: 'disconnected', reason: 'unplugged'});
      }
    });
  }

  registerPort(portHandle) {
    if (!portHandle) return null;
    const key = portHandle.id || portHandle.label || 'USB-1';
    this.knownPorts.set(key, portHandle);
    return key;
  }

  async listAuthorizedPorts() {
    const ports = (await this.serial?.getGrantedPorts?.()) || [];
    return ports.map((p, idx) => {
      const id = p.id || `USB-${idx + 1}`;
      const wrapped = {...p, id};
      this.knownPorts.set(id, wrapped);
      return wrapped;
    });
  }

  async promptUserForPort({allowAll = false} = {}) {
    const port = await this.serial.requestPort({allowAll});
    const id = this.registerPort(port);
    return {...port, id};
  }

  async connectPhysical(portHandleOrId) {
    const handle = typeof portHandleOrId === 'string'
      ? this.knownPorts.get(portHandleOrId)
      : portHandleOrId;
    if (!handle) throw Error('找不到指定的 USB 連接埠，請重新選擇電控板。');
    const id = this.registerPort(handle);

    await this.disconnect();
    await this.serial.open(handle, {baudRate: 115200});
    // Opening a CH340/Nano port toggles DTR and resets ATmega328P; wait for sketch setup().
    await this.sleep(this.bootDelayMs);
    await this.serial.drainInput?.();
    this.mode = 'physical';
    this.activePort = id;
    this.onStateChange({mode: 'physical', port: id});
    return 'ACK: 0';
  }

  async connectSimulator() {
    await this.disconnect();
    this.simulator?.reset?.();
    this.mode = 'simulator';
    this.activePort = 'SIMULATOR';
    this.onStateChange({mode: 'simulator', port: 'SIMULATOR'});
    return 'ACK: 0';
  }

  async disconnect() {
    const prevMode = this.mode;
    this.mode = 'disconnected';
    this.activePort = null;
    if (prevMode === 'physical' || this.serial?.isOpen) {
      await this.serial.close();
    }
    this.onStateChange({mode: 'disconnected'});
    return 'ACK: 0';
  }

  async sendCommand(cmd, {timeoutMs = 2500} = {}) {
    if (this.mode === 'simulator') {
      if (!this.simulator) throw Error('內建模擬器尚未初始化');
      return this.simulator.execute(cmd);
    }
    if (this.mode === 'physical' && this.serial?.isOpen) {
      return this.serial.sendLine(cmd, {timeoutMs});
    }
    throw Error('請先連接 5016B');
  }

  // Compatible adapter for Board / Firmware request(route, params, options) contract
  request = async (route, params = {}, options = {}) => {
    const timeoutMs = options.timeout ?? 2500;
    switch (route) {
      case 'IsConnectedWithMode':
        if (this.mode === 'simulator') return '5';
        if (this.mode === 'physical' && this.serial?.isOpen) return '1';
        return '0';
      case 'GetCOM': {
        const ports = await this.listAuthorizedPorts();
        return JSON.stringify({COM: ports.map(p => p.id)});
      }
      case 'ConnectSerialPort':
        return this.connectPhysical(params.COM);
      case 'ConnectSimulation':
        return this.connectSimulator();
      case 'Disconnect':
        return this.disconnect();
      case 'GO':
      case 'Go':
        return this.sendCommand(params.Data, {timeoutMs});
      default:
        throw Error(`不支援的通訊指令：${route}`);
    }
  };

  async autoConnect({onProgress = () => {}, allowPrompt = true} = {}) {
    let ports = await this.listAuthorizedPorts();
    if (!ports.length && allowPrompt) {
      const picked = await this.promptUserForPort();
      ports = [picked];
    }
    if (!ports.length) {
      throw Error('尚未授權任何 USB 電控板連接埠。');
    }

    const matches = [];
    const diagnostics = [];
    for (const [idx, port] of ports.entries()) {
      onProgress({current: idx + 1, total: ports.length, port: port.id});
      try {
        await this.connectPhysical(port);
        let info = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          const ver = await this.sendCommand('G 10', {timeoutMs: 1800});
          if (!normalizeVersion(ver)) continue;
          const caps = await this.sendCommand('G 1', {timeoutMs: 1800});
          info = inspectFirmware(ver, caps);
          if (!['empty', 'malformed'].includes(info.reason)) break;
        }
        if (info?.board) {
          matches.push({port, info});
          if (ports.length > 1) await this.disconnect();
        } else {
          diagnostics.push({port: port.id, info});
          await this.disconnect();
        }
      } catch (err) {
        diagnostics.push({port: port.id, error: err.message});
        await this.disconnect();
      }
    }

    if (matches.length === 1) {
      const chosen = matches[0];
      if (this.mode !== 'physical') {
        await this.connectPhysical(chosen.port);
      }
      return {connected: true, port: chosen.port.id, info: chosen.info, diagnostics};
    }

    if (matches.length > 1) {
      throw Error('偵測到超過一片 5016B 電控板，請只保留一片或由教師工具指定連接埠。');
    }

    return {connected: false, port: ports[0]?.id || null, diagnostics};
  }

  async flashFirmware({portId, initialize = false, boardType = '5016B', onProgress = () => {}} = {}) {
    const targetId = portId || this.activePort;
    const handle = typeof targetId === 'string' ? this.knownPorts.get(targetId) : targetId;
    if (!handle) throw Error('請先選擇要更新韌體的 USB 連接埠。');
    if (!this.firmwareHex) throw Error('尚未載入內建 YZES 5016B 韌體影像。');

    const id = this.registerPort(handle);
    const tag = BOARD_TAG_OF[boardType];
    if (initialize && !tag) throw Error('未知的板型，無法完成首次設定。');
    // A firmware update must keep the board tag: read it before flashing and compare afterwards.
    let boardBefore = null;
    if (!initialize) {
      try {
        if (this.mode !== 'physical' || this.activePort !== id) await this.connectPhysical(handle);
        boardBefore = inspectFirmware(await this.sendCommand('G 10'), await this.sendCommand('G 1')).board;
      } catch { boardBefore = null; }
    }
    await this.disconnect();

    const flashResult = await flashHexImage(this.serial, handle, this.firmwareHex, {
      expectedSha256: this.firmwareSha256,
      onProgress,
      sleep: this.sleep,
    });

    onProgress({stage: 'verify', percent: 96, message: '燒錄完成，正在重新啟動電控板並驗證版本…'});
    await this.connectPhysical(handle);

    if (initialize) {
      const name = boardType === 'quno' ? 'Quno' : '5016B';
      onProgress({stage: 'eeprom', percent: 98, message: `正在寫入並驗證 ${name} 板型設定（EEPROM）…`});
      const ack = (await this.sendCommand(`S 32 920 ${tag}`)).trim();
      if (ack !== 'OK') throw Error('板型設定寫入失敗');
      await this.sleep(80);
      const readback = (await this.sendCommand('G 33 920')).trim();
      if (readback !== String(tag)) throw Error(`板型設定讀回不符（收到 ${readback}）`);
    }

    const ver = await this.sendCommand('G 10');
    const caps = await this.sendCommand('G 1');
    const info = inspectFirmware(ver, caps);
    if (!info.compatible || !info.board) {
      throw Error('燒錄後版本或板型驗證未通過：' + info.message);
    }
    if (!initialize && boardBefore && info.board !== boardBefore) {
      throw Error(`燒錄後板型與燒錄前不同（燒錄前 ${boardBefore}、燒錄後 ${info.board}），請老師檢查。`);
    }
    if (initialize && info.board !== boardType) {
      throw Error('燒錄後板型與選擇的不同：' + info.message);
    }

    onProgress({
      stage: 'done',
      percent: 100,
      message: '韌體更新與驗證完成！' + (info.oledBitmap ? 'OLED 已可顯示繁體中文。' : ''),
    });
    return {port: id, info, ...flashResult};
  }

  async getStandaloneStatus() {
    const raw = (await this.sendCommand('G 70', {timeoutMs: 1800})).trim();
    const parts = raw.split(',').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) {
      return {supported: false, hasProgram: false, running: false, length: 0};
    }
    return {
      supported: true,
      hasProgram: parts[0] === 1,
      running: parts[1] === 1,
      length: parts[2],
    };
  }

  async uploadStandaloneProgram(compiled, {start = true, onProgress = () => {}} = {}) {
    if (!compiled?.ok || !compiled.hexChunks?.length) {
      throw Error(compiled?.errors?.[0] || '沒有可燒錄的積木程式內容。');
    }
    if (this.mode === 'disconnected') {
      throw Error('請先連接 5016B 電控板再燒錄獨立執行程式。');
    }
    // Check the board before S 71 0: old firmware stops with 5016B pins, and a program for the
    // other board would drive the wrong pins (Quno D2/D4 are buttons).
    const info = inspectFirmware(await this.sendCommand('G 10'), await this.sendCommand('G 1'));
    const want = compiled.board || '5016B';
    const names = {'5016B': '5016B', quno: 'Quno'};
    if (info.board && info.board !== want) {
      throw Error(`這個作品是 ${names[want]} 的積木，目前連的是 ${names[info.board]}，無法燒錄。`);
    }
    if (!info.standaloneVm) {
      const err = Error(`這片 ${names[info.board] || '電控板'} 的韌體尚未支援獨立執行模式，請先升級韌體。`);
      err.needsFirmwareUpgrade = true;
      throw err;
    }
    onProgress({stage: 'stop', percent: 5, message: '正在停止板子上的舊程式…'});
    const stopReply = (await this.sendCommand('S 71 0', {timeoutMs: 2500})).trim();
    if (stopReply !== 'OK') {
      throw Error('這片 5016B 韌體尚未支援獨立執行模式，請先點選「更新 5016B 韌體」再試一次。');
    }

    const total = compiled.hexChunks.length;
    for (let i = 0; i < total; i++) {
      const chunk = compiled.hexChunks[i];
      const percent = Math.round(10 + ((i + 1) / total) * 75);
      onProgress({
        stage: 'write',
        percent,
        message: `正在寫入獨立執行程式（${i + 1}/${total}）…`,
      });
      const res = (await this.sendCommand(chunk.command, {timeoutMs: 3000})).trim();
      if (res !== 'OK') {
        throw Error(`寫入第 ${i + 1} 段程式失敗（${res || '無回應'}）`);
      }
    }

    onProgress({stage: 'verify', percent: 92, message: '正在核對板子內的程式校驗碼…'});
    const status = await this.getStandaloneStatus();
    if (!status.hasProgram || status.length !== compiled.bytecode.length) {
      throw Error('寫入後校驗失敗，請確認 USB 線連接穩定後再試一次。');
    }

    if (start) {
      onProgress({stage: 'start', percent: 96, message: '正在啟動獨立執行程式…'});
      const runReply = (await this.sendCommand('S 71 1', {timeoutMs: 2500})).trim();
      if (runReply !== 'OK') throw Error('獨立執行程式啟動失敗。');
    }

    onProgress({
      stage: 'done',
      percent: 100,
      message: '燒錄完成！現在拔掉 USB 線、改接行動電源也能獨立執行。',
    });
    return {bytes: compiled.bytecode.length, started: start};
  }

  async stopStandalone() {
    const reply = (await this.sendCommand('S 71 0', {timeoutMs: 2000})).trim();
    if (reply !== 'OK') throw Error('無法停止獨立執行程式。');
    return true;
  }

  async clearStandalone() {
    const reply = (await this.sendCommand('S 71 2', {timeoutMs: 2000})).trim();
    if (reply !== 'OK') throw Error('無法清除獨立執行程式。');
    return true;
  }
}
