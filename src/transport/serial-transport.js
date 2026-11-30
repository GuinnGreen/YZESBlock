// Unified SerialTransport interface for YZESBlock 1.0:
// - WebSerialTransport: Chrome / Edge / WebView2 / Electron native Web Serial API
// - TauriSerialTransport: Tauri v2 desktop IPC bridge (enables native USB on macOS WKWebView & Windows)

export const KNOWN_USB_FILTERS = [
  {usbVendorId: 0x1a86}, // WCH CH340 / CH341 (5016B standard)
  {usbVendorId: 0x4348}, // WinChipHead CH341 legacy VID
  {usbVendorId: 0x0403}, // FTDI FT232
  {usbVendorId: 0x10c4}, // Silicon Labs CP210x
  {usbVendorId: 0x2341}, // Official Arduino
];

export class WebSerialTransport {
  constructor(serial = globalThis.navigator?.serial) {
    this.serial = serial;
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.buffer = new Uint8Array(0);
    this.readLoopPromise = null;
    this.closing = false;
    this.disconnectListeners = new Set();
    this._onSerialDisconnect = event => {
      if (this.port && (event.target === this.port || event.port === this.port)) {
        this.close().finally(() => {
          for (const fn of this.disconnectListeners) fn();
        });
      }
    };
    this.serial?.addEventListener?.('disconnect', this._onSerialDisconnect);
  }

  get supported() {
    return !!this.serial;
  }

  onDisconnect(listener) {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  async getGrantedPorts() {
    if (!this.serial) return [];
    const ports = await this.serial.getPorts();
    return ports.map((raw, index) => this._wrapPort(raw, index));
  }

  async requestPort({allowAll = false} = {}) {
    if (!this.serial) {
      throw Error('目前瀏覽器不支援 Web Serial USB 連線，請使用 Google Chrome 或 Microsoft Edge 開啟。');
    }
    const options = allowAll ? {} : {filters: KNOWN_USB_FILTERS};
    const raw = await this.serial.requestPort(options);
    return this._wrapPort(raw, 0);
  }

  _wrapPort(raw, index) {
    if (raw && raw._yzesWrapped) return raw;
    const info = raw.getInfo?.() || {};
    const vid = info.usbVendorId ? info.usbVendorId.toString(16).padStart(4, '0').toUpperCase() : null;
    const pid = info.usbProductId ? info.usbProductId.toString(16).padStart(4, '0').toUpperCase() : null;
    const label = vid ? `USB-${vid}:${pid || '0000'}` : `USB-${index + 1}`;
    return {_yzesWrapped: true, id: label, label, raw, info};
  }

  get isOpen() {
    return !!this.port;
  }

  async open(portHandle, {baudRate = 115200} = {}) {
    await this.close();
    const raw = portHandle?.raw || portHandle;
    if (!raw?.open) throw Error('未選擇有效的 USB 連接埠');
    await raw.open({baudRate, dataBits: 8, stopBits: 1, parity: 'none', bufferSize: 4096});
    this.port = raw;
    this.closing = false;
    this.buffer = new Uint8Array(0);
    this.writer = raw.writable?.getWriter?.() || null;
    this.reader = raw.readable?.getReader?.() || null;
    if (this.reader) {
      this.readLoopPromise = this._pumpReads();
    }
  }

  async _pumpReads() {
    try {
      while (this.reader && !this.closing) {
        const {value, done} = await this.reader.read();
        if (done) break;
        if (value?.length) {
          const merged = new Uint8Array(this.buffer.length + value.length);
          merged.set(this.buffer, 0);
          merged.set(value, this.buffer.length);
          this.buffer = merged;
          if (this._waiter) this._waiter();
        }
      }
    } catch {
      // Closing or unplugging interrupts reader.read(); handled by connection state.
    } finally {
      if (this._waiter) this._waiter();
    }
  }

  async close() {
    this.closing = true;
    if (this._waiter) this._waiter();
    try {
      if (this.reader) {
        await this.reader.cancel().catch(() => {});
        this.reader.releaseLock();
      }
    } catch {}
    try {
      if (this.writer) {
        this.writer.releaseLock();
      }
    } catch {}
    this.reader = null;
    this.writer = null;
    if (this.readLoopPromise) {
      await this.readLoopPromise.catch(() => {});
      this.readLoopPromise = null;
    }
    const raw = this.port;
    this.port = null;
    this.buffer = new Uint8Array(0);
    if (raw) {
      await raw.close().catch(() => {});
    }
  }

  async setSignals(signals) {
    if (!this.port) throw Error('連接埠尚未開啟');
    if (typeof this.port.setSignals === 'function') {
      await this.port.setSignals(signals);
    }
  }

  async drainInput() {
    this.buffer = new Uint8Array(0);
  }

  async writeBytes(bytes) {
    if (!this.port || !this.writer) throw Error('控制板尚未連線');
    const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    await this.writer.write(data);
  }

  async readBytes(length, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (this.buffer.length < length) {
      if (!this.port || this.closing) throw Error('連接埠已中斷');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error('控制板回應逾時');
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          this._waiter = null;
          resolve();
        }, Math.min(remaining, 50));
        this._waiter = () => {
          clearTimeout(timer);
          this._waiter = null;
          resolve();
        };
      });
    }
    const out = this.buffer.slice(0, length);
    this.buffer = this.buffer.slice(length);
    return out;
  }

  async readLine(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    const decoder = new TextDecoder('utf-8');
    while (true) {
      const nl = this.buffer.indexOf(0x0a); // '\n'
      if (nl >= 0) {
        const lineBytes = this.buffer.slice(0, nl + 1);
        this.buffer = this.buffer.slice(nl + 1);
        return decoder.decode(lineBytes).replace(/[\r\n]+$/, '');
      }
      if (!this.port || this.closing) throw Error('連接埠已中斷');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error('控制板回應逾時');
      await new Promise(resolve => {
        const timer = setTimeout(() => {
          this._waiter = null;
          resolve();
        }, Math.min(remaining, 50));
        this._waiter = () => {
          clearTimeout(timer);
          this._waiter = null;
          resolve();
        };
      });
    }
  }

  async sendLine(command, {timeoutMs = 2500} = {}) {
    const clean = String(command ?? '').replace(/[\r\n]+/g, '');
    await this.drainInput();
    await this.writeBytes(new TextEncoder().encode(clean + '\r\n'));
    return this.readLine(timeoutMs);
  }
}

export class TauriSerialTransport {
  constructor(invoke = globalThis.__TAURI_INTERNALS__?.invoke) {
    this.invoke = invoke;
    this.activePort = null;
    this.disconnectListeners = new Set();
  }

  get supported() {
    return typeof this.invoke === 'function';
  }

  onDisconnect(listener) {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  async getGrantedPorts() {
    const list = await this.invoke('serial_list_ports');
    return list.map(p => ({_yzesWrapped: true, id: p.name, label: p.label || p.name, raw: p}));
  }

  async requestPort() {
    const ports = await this.getGrantedPorts();
    if (!ports.length) throw Error('找不到已連接的 USB 串列裝置');
    return ports[0];
  }

  get isOpen() {
    return !!this.activePort;
  }

  async open(portHandle, {baudRate = 115200} = {}) {
    await this.close();
    const name = portHandle?.id || portHandle?.name || String(portHandle);
    await this.invoke('serial_open', {portName: name, baudRate});
    this.activePort = name;
  }

  async close() {
    if (!this.activePort) return;
    const name = this.activePort;
    this.activePort = null;
    await this.invoke('serial_close', {portName: name}).catch(() => {});
  }

  async setSignals({dataTerminalReady = false, requestToSend = false} = {}) {
    if (!this.activePort) throw Error('連接埠尚未開啟');
    await this.invoke('serial_set_signals', {
      portName: this.activePort,
      dtr: !!dataTerminalReady,
      rts: !!requestToSend,
    });
  }

  async drainInput() {
    if (!this.activePort) return;
    await this.invoke('serial_drain', {portName: this.activePort}).catch(() => {});
  }

  async writeBytes(bytes) {
    if (!this.activePort) throw Error('控制板尚未連線');
    await this.invoke('serial_write', {portName: this.activePort, data: Array.from(bytes)});
  }

  async readBytes(length, timeoutMs = 2000) {
    if (!this.activePort) throw Error('連接埠已中斷');
    const arr = await this.invoke('serial_read_exact', {portName: this.activePort, length, timeoutMs});
    return Uint8Array.from(arr);
  }

  async readLine(timeoutMs = 2000) {
    if (!this.activePort) throw Error('連接埠已中斷');
    return await this.invoke('serial_read_line', {portName: this.activePort, timeoutMs});
  }

  async sendLine(command, {timeoutMs = 2500} = {}) {
    const clean = String(command ?? '').replace(/[\r\n]+/g, '');
    await this.drainInput();
    await this.writeBytes(new TextEncoder().encode(clean + '\r\n'));
    return this.readLine(timeoutMs);
  }
}

export function createSerialTransport() {
  if (globalThis.navigator?.serial) return new WebSerialTransport(globalThis.navigator.serial);
  if (globalThis.__TAURI_INTERNALS__?.invoke) return new TauriSerialTransport(globalThis.__TAURI_INTERNALS__.invoke);
  return new WebSerialTransport(null);
}
