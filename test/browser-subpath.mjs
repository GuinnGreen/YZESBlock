import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

// GitHub Pages serves the site from /<repo>/, not from the host root. Root-served tests cannot
// catch absolute-path bugs, so run the same build under a sub-path and require zero failed requests.
const PORT = 4447;
const BASE = '/YZESBlock';
const URL_BASE = `http://127.0.0.1:${PORT}${BASE}/`;

const server = spawn('node', ['scripts/preview.mjs'], {
  env: { ...process.env, PORT: String(PORT), BASE_PATH: BASE },
  stdio: 'ignore',
});
const stopServer = () => { try { server.kill(); } catch {} };
process.on('exit', stopServer);
await new Promise(r => setTimeout(r, 1200));

const costumes = JSON.parse(fs.readFileSync('dist/libraries/costumes.json', 'utf8'));
const sample = costumes.find(c => c.dataFormat === 'svg' && c.assetId);
assert(sample, 'costume library should contain an svg asset');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const failed = [], pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('requestfailed', r => failed.push('FAILED ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`); });

  await page.goto(URL_BASE, { waitUntil: 'load' });
  await page.waitForFunction(
    () => window.YZESBlock?.vm?.runtime?.targets?.length >= 3 && window.YZESBlock?.ui,
    null,
    { timeout: 60000 },
  );

  // A built-in library asset must come back through scratch-storage's fetch worker.
  const loaded = await page.evaluate(async (asset) => {
    const storage = window.YZESBlock.vm.runtime.storage;
    const result = await storage.load(storage.AssetType.ImageVector, asset.assetId, asset.dataFormat);
    return result ? { bytes: result.data.length } : null;
  }, sample);
  assert(loaded && loaded.bytes > 0, 'library asset must load through the fetch worker under a sub-path');

  // The service worker must activate with the sub-path as its scope.
  const sw = await page.evaluate(async () => {
    for (let i = 0; i < 40; i++) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.active) return { scope: reg.scope, state: reg.active.state };
      await new Promise(r => setTimeout(r, 500));
    }
    return null;
  });
  assert(sw, 'service worker must become active');
  assert.equal(sw.scope, URL_BASE);

  assert.deepEqual(failed, [], `requests failed under sub-path: ${failed.join(', ')}`);
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('; ')}`);
  console.log('PASS: sub-path (GitHub Pages) deployment: zero failed requests, library asset via fetch worker, service worker scope', sw.scope);
} finally {
  await browser.close();
  stopServer();
}
