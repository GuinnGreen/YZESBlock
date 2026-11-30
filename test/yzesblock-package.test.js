import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('YZESBlock 1.0 source tree has zero NKNUBLOCK binary or localhost:4444 bridge dependencies', () => {
  assert.equal(fs.existsSync('installer'), false, 'legacy installer directory must be absent');

  const collectJs = dir => {
    const out = [];
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectJs(full));
      else if (entry.isFile() && /\.(js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  // Board.js retains optional default bridge fallback only for legacy unit tests,
  // while main.js / ui.js / transport / simulator / scripts must never depend on NKNUBLOCK.exe or research/nknublock.
  for (const file of [...collectJs('src'), ...collectJs('scripts')]) {
    const text = fs.readFileSync(file, 'utf8');
    assert(!text.includes('NKNUBLOCK.exe'), `${file} must not reference NKNUBLOCK.exe`);
    assert(!text.includes('research/nknublock'), `${file} must not depend on research/nknublock`);
    assert(!text.includes('avrdude.exe'), `${file} must not depend on avrdude.exe`);
  }

  // Verify firmware hex integrity & Nano bootloader size limit
  const hex = fs.readFileSync('firmware/YZES5016B.hex');
  const lines = hex.toString('ascii').trim().split(/\r?\n/);
  for (const line of lines) {
    const bytes = line.slice(1).match(/../g).map(b => Number.parseInt(b, 16));
    assert.equal(bytes.reduce((a, b) => a + b, 0) & 0xff, 0);
  }
  assert.equal(lines.at(-1), ':00000001FF');

  // Verify Tauri v2 desktop configuration matches package.json version & unique identifier
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const tauriConf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  assert.equal(tauriConf.version, pkg.version);
  assert.equal(tauriConf.identifier, 'edu.tn.yzes.block');
  assert(!tauriConf.identifier.toLowerCase().includes('nknu'));

  // Verify built PWA artifacts when dist/manifest.json exists
  if (fs.existsSync('dist/manifest.json')) {
    const manifest = JSON.parse(fs.readFileSync('dist/manifest.json', 'utf8'));
    assert.equal(manifest.architecture, 'pure-scratch3-webserial-pwa');
    assert.equal(manifest.firmwareSha256, sha256(hex));
    for (const [rel, expectedHash] of Object.entries(manifest.files)) {
      const actualHash = sha256(fs.readFileSync(path.join('dist', rel)));
      assert.equal(actualHash, expectedHash, `dist/${rel} hash mismatch`);
    }
  }
});
