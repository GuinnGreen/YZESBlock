// Pure JavaScript Intel HEX parser & STK500v1 (Optiboot / Arduino Nano Old Bootloader) programmer
// for ATmega328P over Web Serial / Tauri SerialTransport. Zero native or PowerShell dependencies.

export const ATMEGA328P_SIGNATURE = [0x1e, 0x95, 0x0f];
export const ATMEGA328P_FLASH_LIMIT = 30720; // Reserve 2 KB for Nano bootloader
export const PAGE_SIZE = 128;

const STK_OK = 0x10;
const STK_INSYNC = 0x14;
const CRC_EOP = 0x20;
const STK_GET_SYNC = 0x30;
const STK_ENTER_PROGMODE = 0x50;
const STK_LEAVE_PROGMODE = 0x51;
const STK_LOAD_ADDRESS = 0x55;
const STK_PROG_PAGE = 0x64;
const STK_READ_PAGE = 0x74;
const STK_READ_SIGN = 0x75;

export async function sha256Hex(textOrBytes) {
  const data = typeof textOrBytes === 'string' ? new TextEncoder().encode(textOrBytes) : textOrBytes;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function parseIntelHex(hexText, {maxAddress = ATMEGA328P_FLASH_LIMIT, pageSize = PAGE_SIZE} = {}) {
  const lines = String(hexText ?? '').trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw Error('韌體 HEX 內容為空');

  const memory = new Uint8Array(maxAddress).fill(0xff);
  const touched = new Uint8Array(maxAddress);
  let upperAddress = 0;
  let maxWritten = 0;
  let sawEof = false;

  for (const [lineIndex, line] of lines.entries()) {
    if (!line.startsWith(':') || line.length < 11 || (line.length - 1) % 2 !== 0) {
      throw Error(`韌體 HEX 第 ${lineIndex + 1} 行格式錯誤`);
    }
    const bytes = [];
    for (let i = 1; i < line.length; i += 2) {
      const val = Number.parseInt(line.slice(i, i + 2), 16);
      if (Number.isNaN(val)) throw Error(`韌體 HEX 第 ${lineIndex + 1} 行含無效十六進位字元`);
      bytes.push(val);
    }
    const sum = bytes.reduce((acc, b) => (acc + b) & 0xff, 0);
    if (sum !== 0) throw Error(`韌體 HEX 第 ${lineIndex + 1} 行總和檢查碼錯誤`);

    const count = bytes[0];
    if (bytes.length !== 5 + count) throw Error(`韌體 HEX 第 ${lineIndex + 1} 行資料長度不符`);
    const offset = (bytes[1] << 8) | bytes[2];
    const type = bytes[3];

    if (type === 0x00) {
      for (let i = 0; i < count; i++) {
        const addr = upperAddress + offset + i;
        if (addr >= maxAddress) {
          throw Error(`韌體影像超出 Nano 可用空間（位址 ${addr} >= ${maxAddress}）`);
        }
        memory[addr] = bytes[4 + i];
        touched[addr] = 1;
        if (addr + 1 > maxWritten) maxWritten = addr + 1;
      }
    } else if (type === 0x01) {
      sawEof = true;
      break;
    } else if (type === 0x02) {
      if (count !== 2) throw Error('無效的區段位址紀錄');
      upperAddress = ((bytes[4] << 8) | bytes[5]) << 4;
    } else if (type === 0x04) {
      if (count !== 2) throw Error('無效的延伸線性位址紀錄');
      upperAddress = ((bytes[4] << 8) | bytes[5]) << 16;
    }
  }

  if (!sawEof) throw Error('韌體 HEX 缺少結尾紀錄（EOF）');
  if (maxWritten === 0) throw Error('韌體 HEX 未包含任何有效程式資料');

  const pages = [];
  for (let base = 0; base < maxWritten; base += pageSize) {
    let hasData = false;
    for (let i = 0; i < pageSize && base + i < maxAddress; i++) {
      if (touched[base + i]) {
        hasData = true;
        break;
      }
    }
    if (hasData) {
      pages.push({
        byteAddress: base,
        wordAddress: base >> 1,
        data: memory.slice(base, base + pageSize),
      });
    }
  }

  return {pages, totalBytes: maxWritten, pageSize};
}

class Stk500Client {
  constructor(transport, sleep) {
    this.transport = transport;
    this.sleep = sleep;
  }

  async command(payload, responseDataBytes = 0, timeoutMs = 800) {
    await this.transport.drainInput?.();
    await this.transport.writeBytes(Uint8Array.from(payload));
    const reply = await this.transport.readBytes(responseDataBytes + 2, timeoutMs);
    if (reply.length !== responseDataBytes + 2 || reply[0] !== STK_INSYNC || reply[reply.length - 1] !== STK_OK) {
      throw Error(`STK500 回應不符預期（收到 ${Array.from(reply, b => b.toString(16).padStart(2, '0')).join(' ') || '空'}）`);
    }
    return reply.subarray(1, 1 + responseDataBytes);
  }

  async pulseReset() {
    await this.transport.setSignals({dataTerminalReady: false, requestToSend: false});
    await this.sleep(50);
    await this.transport.setSignals({dataTerminalReady: true, requestToSend: true});
    await this.sleep(50);
    await this.transport.setSignals({dataTerminalReady: false, requestToSend: false});
    await this.sleep(160);
  }

  async sync(attempts = 8) {
    let lastError = null;
    for (let i = 0; i < attempts; i++) {
      try {
        await this.command([STK_GET_SYNC, CRC_EOP], 0, 250);
        return;
      } catch (err) {
        lastError = err;
        await this.sleep(60);
      }
    }
    throw lastError || Error('無法與 Bootloader 同步');
  }

  async readSignature() {
    const sig = await this.command([STK_READ_SIGN, CRC_EOP], 3, 500);
    return Array.from(sig);
  }

  async enterProgMode() {
    await this.command([STK_ENTER_PROGMODE, CRC_EOP], 0, 500);
  }

  async leaveProgMode() {
    await this.command([STK_LEAVE_PROGMODE, CRC_EOP], 0, 500);
  }

  async loadWordAddress(wordAddress) {
    await this.command([STK_LOAD_ADDRESS, wordAddress & 0xff, (wordAddress >> 8) & 0xff, CRC_EOP], 0, 500);
  }

  async writePage(page) {
    await this.loadWordAddress(page.wordAddress);
    const len = page.data.length;
    const packet = new Uint8Array(5 + len);
    packet[0] = STK_PROG_PAGE;
    packet[1] = (len >> 8) & 0xff;
    packet[2] = len & 0xff;
    packet[3] = 0x46; // 'F' Flash memory
    packet.set(page.data, 4);
    packet[4 + len] = CRC_EOP;
    await this.command(packet, 0, 1200);
  }

  async readPage(wordAddress, byteLength) {
    await this.loadWordAddress(wordAddress);
    const cmd = [STK_READ_PAGE, (byteLength >> 8) & 0xff, byteLength & 0xff, 0x46, CRC_EOP];
    return this.command(cmd, byteLength, 1200);
  }
}

export async function probeBootloader(transport, portHandle, {
  baudRates = [115200, 57600],
  onProgress = () => {},
  sleep = ms => new Promise(r => setTimeout(r, ms)),
} = {}) {
  let signatureMismatch = null;
  for (const baudRate of baudRates) {
    onProgress({stage: 'probe', percent: 5, baudRate, message: `正在確認控制板晶片與連接速度（${baudRate} bps）…`});
    try {
      await transport.close();
      await transport.open(portHandle, {baudRate});
      const stk = new Stk500Client(transport, sleep);
      await stk.pulseReset();
      await stk.sync();
      const signature = await stk.readSignature();
      const matches = ATMEGA328P_SIGNATURE.every((b, idx) => signature[idx] === b);
      if (!matches) {
        signatureMismatch = signature.map(b => '0x' + b.toString(16).padStart(2, '0')).join(' ');
        await stk.leaveProgMode().catch(() => {});
        await transport.close();
        break;
      }
      return {stk, baudRate, signature};
    } catch {
      await transport.close().catch(() => {});
    }
  }
  if (signatureMismatch) {
    throw Error(`偵測到的晶片簽章（${signatureMismatch}）不是 ATmega328P，已取消寫入以保護硬體。`);
  }
  throw Error('未能確認 ATmega328P Bootloader（已測試 115200 與 57600 bps），尚未寫入任何韌體。請檢查 USB 連接線與驅動程式。');
}

export async function flashHexImage(transport, portHandle, hexText, {
  expectedSha256 = null,
  baudRates = [115200, 57600],
  onProgress = () => {},
  sleep = ms => new Promise(r => setTimeout(r, ms)),
} = {}) {
  if (expectedSha256) {
    const actualHash = await sha256Hex(hexText);
    if (actualHash.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw Error('內建韌體檔案雜湊核對不符，已中止燒錄。');
    }
  }

  const parsed = parseIntelHex(hexText);
  const {stk, baudRate} = await probeBootloader(transport, portHandle, {baudRates, onProgress, sleep});

  try {
    await stk.enterProgMode();
    const total = parsed.pages.length;

    for (let i = 0; i < total; i++) {
      const percent = 10 + Math.round(((i + 1) / total) * 55);
      onProgress({
        stage: 'flash',
        percent,
        baudRate,
        message: `正在寫入韌體（${i + 1} / ${total} 頁，${percent}%）…請勿拔除 USB`,
      });
      await stk.writePage(parsed.pages[i]);
    }

    for (let i = 0; i < total; i++) {
      const page = parsed.pages[i];
      const percent = 65 + Math.round(((i + 1) / total) * 30);
      onProgress({
        stage: 'verify-flash',
        percent,
        baudRate,
        message: `正在讀回核對快閃記憶體（${i + 1} / ${total} 頁，${percent}%）…`,
      });
      const readback = await stk.readPage(page.wordAddress, page.data.length);
      for (let b = 0; b < page.data.length; b++) {
        if (readback[b] !== page.data[b]) {
          throw Error(`韌體讀回校驗失敗（位址 0x${(page.byteAddress + b).toString(16)}）`);
        }
      }
    }

    await stk.leaveProgMode().catch(() => {});
  } finally {
    await transport.close().catch(() => {});
  }

  return {baudRate, pagesWritten: parsed.pages.length, totalBytes: parsed.totalBytes};
}
