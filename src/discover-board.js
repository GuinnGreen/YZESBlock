import { inspectFirmware, normalizeVersion } from './firmware.js';

// Only firmware queries: never flash, set EEPROM, or execute actuator commands.
// adopt: leave the port open when the only confirmed board is the last one probed, so the
// caller verifies firmware on that connection instead of resetting the Nano a second time.
// prefer: the port that worked last time; probed last so adoption applies to it.
export async function discoverBoards(request, {progress = () => {}, cancelled = () => false, adopt = false, prefer = null} = {}) {
  const data = JSON.parse(await request('GetCOM'));
  if (!Array.isArray(data.COM)) throw Error('無法取得連接埠清單，請重新啟動橋接程式。');
  const ports = [...new Set(data.COM.filter(p => /^COM\d+$/i.test(p)))];
  if (ports.includes(prefer)) ports.push(...ports.splice(ports.indexOf(prefer), 1));
  const results = [];
  let connected = null;
  for (const [index, port] of ports.entries()) {
    if (cancelled()) break;
    progress(index + 1, ports.length);
    let result = {port, board5016B:false, message:'未收到可辨識的電控板回應。'};
    try {
      await request('Disconnect');
      // Probes use shorter limits than normal commands: Bluetooth and other non-board COM ports never answer.
      const ack = String(await request('ConnectSerialPort', {COM:port}, {timeout:6000})).trim();
      if (!/^ACK:\s*0$/.test(ack)) throw Error('連接埠無法開啟或已被其他程式使用。');
      for (let attempt = 0; attempt < 2 && !cancelled(); attempt++) {
        const version = await request('GO', {Data:'G 10'}, {timeout:5000});
        if (!/^Arduino\s*:/i.test(normalizeVersion(version))) continue;
        const capabilities = await request('GO', {Data:'G 1'}, {timeout:5000});
        result = {port, ...inspectFirmware(version, capabilities)};
        if (!['empty', 'malformed'].includes(result.reason)) break;
      }
    } catch (e) { result.message = e.message; }
    finally {
      const keep = adopt && result.board5016B && index === ports.length - 1 && !cancelled() &&
        !results.some(r => r.board5016B);
      if (keep) connected = port;
      // Do not probe another port unless the previous connection has closed.
      const ack = keep ? 'OK' : String(await request('Disconnect')).trim();
      if (!/^(ACK:\s*0|OK)$/.test(ack)) throw Error('無法確認已中斷連線，請重新啟動橋接程式再試。');
    }
    results.push(result);
  }
  return {results, matches:results.filter(r => r.board5016B), cancelled:cancelled(), connected};
}
