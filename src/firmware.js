export const STANDARD_VERSION = "Arduino:3.1.0";
export const YZES_VERSION_PREFIX = "YZES-5016B:";
const accepted = new Set([STANDARD_VERSION, "Arduino:4.0.2", "YZES-5016B:1.0.0"]);
export function normalizeVersion(raw) {
  const lines = String(raw ?? '').split(/[\r\n]+/).map(x=>x.trim()).filter(x=>x && !/^G\s+10$/i.test(x));
  if (lines.length !== 1) return '';
  return lines[0]
    .replace(/^Arduino[ \t]*:[ \t]*/i, 'Arduino:')
    .replace(/^YZES-5016B[ \t]*:[ \t]*/i, 'YZES-5016B:');
}
// EEPROM 920 board tag written during first-time setup.
export const BOARD_TAGS = {5: '5016B', 6: 'quno'};
export const BOARD_TAG_OF = {'5016B': 5, quno: 6};
// Quno uses an official-Arduino USB chip (VID 0x2341); 5016B uses a CH340. Only a preselection:
// the teacher confirms the board type during first-time setup.
export function defaultBoardForPort(port) {
  const vid = port?.info?.usbVendorId;
  if (vid === 0x2341 || (vid === undefined && /^USB-2341:/i.test(port?.id || ''))) return 'quno';
  return '5016B';
}
export function inspectFirmware(version, capabilities) {
  const rawCapabilities = String(capabilities ?? "");
  const lines = rawCapabilities.split(/\r?\n|\r/).map(s => s.trim()).filter(s => s && !/^G\s+1$/.test(s));
  const matches = lines.map(s => s.match(/^(\d+(?:[ \t]*,[ \t]*\d+)*)[ \t]*:[ \t]*(\d+)$/));
  const valid = matches.length > 0 && matches.every(Boolean);
  const types = valid ? [...new Set(matches.map(m => Number(m[2])))] : [];
  const boardType = types.length === 1 ? types[0] : null;
  const reason = !lines.length ? 'empty' : !valid ? 'malformed' : types.length > 1 ? 'conflict' :
    BOARD_TAGS[boardType] ? 'confirmed' : [0,255].includes(boardType) ? 'unset' : 'other';
  const board = reason === 'confirmed' ? BOARD_TAGS[boardType] : null;
  const messages = {
    confirmed: board === 'quno' ? '控制板回報 Quno 板型代碼 6。' : '控制板回報 5016B 板型代碼 5。',
    empty: '未收到板型資料。請確認 USB 連接穩定，再重新連線。',
    malformed: '板型回應格式不完整或無法解析。請將診斷資料交給老師檢查韌體。',
    conflict: '收到互相矛盾的板型代碼。請重新連線，並將診斷資料交給老師。',
    unset: `板型代碼為 ${boardType}，可能尚未設定或設定已遺失；不能據此確認是 5016B。`,
    other: `控制板回報板型代碼 ${boardType}，與 5016B 的代碼 5 不同，請老師確認板子與韌體設定。`
  };
  const rawVersion = String(version ?? '');
  const normalizedVersion = normalizeVersion(rawVersion);
  const board5016B = board === '5016B';
  const boardQuno = board === 'quno';
  // Capability 60 (OLED bitmap) and 70 (standalone VM) only exist in the YZES firmware.
  const oledBitmap = valid && matches.some(m => m[1].split(',').some(id => Number(id) === 60));
  const hasCap = id => valid && matches.some(m => m[1].split(',').some(c => Number(c) === id));
  // Quno standalone programs use the pin-addressed VM ops of capability 72.
  const standaloneVm = hasCap(70) && (board !== 'quno' || hasCap(72));
  return {version: normalizedVersion, rawVersion, rawCapabilities, boardType, reason, oledBitmap, standaloneVm,
    message: messages[reason], board, board5016B, boardQuno, compatible: board !== null && accepted.has(normalizedVersion)};
}
export class Firmware {
  constructor({request, stop, changed, status, sleep = ms => new Promise(r => setTimeout(r, ms))}) {
    Object.assign(this, {request, stop, changed, status, sleep});
    this.epoch = 0;
    this.busy = false;
    this.port = null;
    this.info = null;
    this.verified = false;
  }
  async read() {
    const epoch = this.epoch;
    const current = () => { if (epoch !== this.epoch) throw Error('連線已變更，請重新確認韌體。'); };
    for (let attempt = 1; attempt <= 3; attempt++) {
      current();
      const version = await this.request('GO', {Data:'G 10'});
      current();
      const capabilities = await this.request('GO', {Data:'G 1'});
      current();
      const info = {...inspectFirmware(version, capabilities), attempts: attempt};
      if (!['empty', 'malformed'].includes(info.reason) || attempt === 3) return info;
      await this.sleep(300);
    }
  }
  invalidate() {
    this.epoch++;
    this.info = null;
    this.port = null;
    this.verified = false;
  }
  async check(port) {
    const epoch = ++this.epoch;
    this.port = port;
    this.verified = false;
    let info;
    try { info = await this.read(); }
    catch (e) {
      info = {...inspectFirmware('', ''), reason:'unavailable', message:'無法取得韌體資料：' + e.message};
    }
    if (epoch !== this.epoch) throw Error('連線已變更，請重新確認韌體。');
    this.info = info;
    this.verified = info.compatible;
    return info;
  }
  async update({initialize = false, confirmed = false, port} = {}) {
    if (this.busy) throw Error('韌體更新正在進行，請勿重複操作。');
    if (initialize && (!confirmed || !/^COM\d+$/i.test(port || '')))
      throw Error('請由老師確認首次設定並選擇 USB 連接埠。');
    if (initialize) this.port = port;
    if (!/^COM\d+$/i.test(this.port || '') || (!initialize && !this.info?.board5016B))
      throw Error('必須先確認 USB 連接埠與 5016B 板型，才能更新韌體。');
    this.progressRecord = null;
    this.progressStage = 'prepare';
    this.initializing = initialize;
    this.busy = true;
    this.verified = false;
    this.changed('正在停止積木並確認控制板…');
    try {
      await this.stop({localOnly: initialize});
      this.previousRecord = this.status ? await this.status() : null;
      if (this.previousRecord?.state === "running") throw Error("上次燒錄仍未確認結束，請老師檢查燒錄紀錄。");
      // Recheck immediately before the destructive operation; never guess a COM port.
      const ports = JSON.parse(await this.request('GetCOM')).COM;
      if (!Array.isArray(ports) || !ports.includes(this.port)) throw Error('原 USB 連接埠已消失，請重新連線檢查。');
      if (!initialize) {
        const fresh = await this.read();
        if (!fresh.board5016B) throw Error(fresh.message + ' 已取消燒錄。');
      }
      await this.request('Disconnect');
      this.changed('正在燒錄韌體，請勿中斷…');
      this.uncertain = true;
      // No short fetch timeout: cancelling HTTP does not cancel the physical flash.
      const reminder = setTimeout(() => {
        if (this.uncertain) this.changed('仍在等待燒錄程序。可查詢狀態，但請勿拔除 USB 或再次燒錄。', false);
      }, 45000);
      let watching = true, readingStatus = false, lastStage = '';
      const progress = setInterval(async () => {
        if (!this.status || readingStatus || !watching || this.recovering) return;
        readingStatus = true;
        try {
          const record = await this.status();
          if (!watching || !this.uncertain || this.recovering || !record || record.id === this.previousRecord?.id || record.port !== this.port) return;
          this.progressRecord = record;
          this.progressStage = record.stage;
          if (record.state === 'running' && record.stage !== lastStage) {
            lastStage = record.stage;
            const stages = {prepare:'正在啟動燒錄工具…', arguments:'正在確認連接埠…', files:'正在檢查韌體檔案…', probe:'正在確認控制板晶片與連接速度…', flash:'正在寫入韌體並核對資料，請勿拔除 USB…'};
            this.changed(stages[record.stage] || '正在處理控制板，請稍候…');
          }
        } catch { /* Keep waiting for a verifiable completion record. */ }
        finally { readingStatus = false; }
      }, 1000);
      try { await this.request('FLASHNANO', {Data:this.port}, {timeout:0}); }
      finally { watching = false; clearInterval(progress); clearTimeout(reminder); }
      if (!this.verified && !this.recovering) await this.verifyCompletion();
    } catch(e) {
      this.changed('未能確認更新成功：' + e.message + ' 請勿立即再次燒錄；若燒錄視窗仍在執行，請保持 USB 連接並請老師協助。', false);
      throw e;
    } finally { this.busy = !!this.uncertain; }
  }
  async verifyCompletion() {
    if (this.status) {
      const record = await this.status();
      if (!record || record.id === this.previousRecord?.id || record.port !== this.port || record.state !== 'finished')
        throw Error('尚未取得這次燒錄的完成紀錄，請稍後重新查詢狀態。');
      this.progressRecord = record;
      this.uncertain = false;
      if (record.exitCode !== 0) throw Error(record.stage === 'probe' ? '未能確認 ATmega328P 或連接速度，尚未寫入韌體。請檢查 USB、驅動與板子型號。' : '燒錄程序未完成，請老師展開教師診斷資訊查看原因。');
    } else this.uncertain = false;
    this.progressStage = 'verify';
    this.changed('燒錄程序已結束，正在重新連線與驗證…');
    await this.sleep(3500);
    const response = (await this.request('ConnectSerialPort', {COM:this.port})).trim();
    if (!/^ACK:\s*0$/.test(response)) throw Error('重新連線失敗：' + response);
    this.info = await this.read();
    if (this.initializing) {
      if (this.info.version !== STANDARD_VERSION) throw Error('韌體版本未通過驗證，尚未寫入板型設定。');
      this.changed('正在設定 5016B 板型並讀回確認…');
      // Write only the board tag; preserve unrelated EEPROM data and pin defaults.
      const ack = String(await this.request('GO', {Data:'S 32 920 5'})).trim();
      if (!/^(OK|ACK:\s*0)$/.test(ack)) throw Error('板型設定寫入失敗，請交由老師檢查。');
      await this.sleep(100);
      if (String(await this.request('GO', {Data:'G 33 920'})).trim() !== '5')
        throw Error('板型設定讀回不符，尚未完成首次設定。');
      await this.request('Disconnect');
      const reconnect = String(await this.request('ConnectSerialPort', {COM:this.port})).trim();
      if (!/^ACK:\s*0$/.test(reconnect)) throw Error('設定後重新連線失敗：' + reconnect);
      this.info = await this.read();
    }
    if (!this.info.board5016B || this.info.version !== STANDARD_VERSION)
      throw Error('燒錄後版本或板型驗證未通過，請交由教師檢查。');
    this.verified = true;
    this.changed('韌體更新與重新連線驗證完成。' + (this.info.oledBitmap ? 'OLED 已可顯示中文。' : '') + '積木維持停止，請自行按綠旗開始。', true);
  }
  async recover() {
    if (!this.uncertain || this.recovering) throw Error('目前沒有可查詢的燒錄工作。');
    this.recovering = true;
    try { await this.verifyCompletion(); }
    catch(e) { this.changed(e.message, false); throw e; }
    finally { this.recovering = false; this.busy = !!this.uncertain; }
  }

}
