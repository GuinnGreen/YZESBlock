import JSZip from 'jszip';
import { NOTES } from './board.js';

const LEGACY_EXTENSIONS = new Set(['NKNU', 'NKNUIO', 'NKNUIOT', 'NKNUML']);

function closestNoteName(rawFreq) {
  const num = Number(rawFreq);
  if (!Number.isFinite(num) || num <= 0) {
    if (typeof rawFreq === 'string' && rawFreq in NOTES) return rawFreq;
    return '中音 Do';
  }
  let best = '中音 Do';
  let bestDiff = Infinity;
  for (const [name, hz] of Object.entries(NOTES)) {
    const diff = Math.abs(hz - num);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = name;
    }
  }
  return best;
}

function readShadowLiteral(blocks, inputTuple) {
  if (!Array.isArray(inputTuple)) return null;
  const payload = inputTuple[1];
  if (Array.isArray(payload)) {
    return payload[1] ?? null;
  }
  if (typeof payload === 'string' && blocks[payload]) {
    const shadow = blocks[payload];
    const firstField = Object.values(shadow.fields || {})[0];
    if (Array.isArray(firstField)) return firstField[0];
  }
  return null;
}

function makeNumberInput(val) {
  return [1, [4, String(val)]];
}

function makeStringInput(val) {
  return [1, [10, String(val)]];
}

function addMenuShadow(blocks, parentId, menuOpcode, fieldName, value) {
  const shadowId = `${parentId}_menu_${fieldName}`;
  blocks[shadowId] = {
    opcode: menuOpcode,
    next: null,
    parent: parentId,
    inputs: {},
    fields: {[fieldName]: [String(value), null]},
    shadow: true,
    topLevel: false,
  };
  return [1, shadowId];
}

function detachLegacyChildren(blocks, block, keepIds = new Set()) {
  for (const tuple of Object.values(block.inputs || {})) {
    if (!Array.isArray(tuple)) continue;
    for (const item of tuple.slice(1)) {
      if (typeof item === 'string' && blocks[item]?.shadow && !keepIds.has(item)) {
        delete blocks[item];
      }
    }
  }
}

export function migrateProjectJSON(rawProject) {
  const project = structuredClone(rawProject);
  let convertedCount = 0;
  const warnings = [];
  const usedExtensions = new Set(
    (project.extensions || []).filter(ext => !LEGACY_EXTENSIONS.has(ext)),
  );

  for (const target of project.targets || []) {
    const blocks = target.blocks || {};
    for (const [blockId, block] of Object.entries(blocks)) {
      if (!block || typeof block !== 'object' || !block.opcode) continue;

      if (block.opcode.startsWith('classroom5016_')) {
        usedExtensions.add('classroom5016');
        continue;
      }
      if (block.opcode.startsWith('classroomAI_')) {
        usedExtensions.add('classroomAI');
        continue;
      }

      if (/^NKNU(IO|IOT|ML)?_menu_/.test(block.opcode)) {
        // Handled or pruned when parent block is converted
        continue;
      }

      if (!/^NKNU(IO|IOT|ML)?_/.test(block.opcode)) continue;

      const shortOp = block.opcode.replace(/^NKNU(IO|IOT|ML)?_/, '');

      if (shortOp === 'SetServo') {
        const angleInput = block.inputs?.VALUE || makeNumberInput(90);
        detachLegacyChildren(blocks, block, new Set(typeof angleInput[1] === 'string' ? [angleInput[1]] : []));
        block.opcode = 'classroom5016_servo';
        block.inputs = {ANGLE: angleInput};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetMoto' || shortOp === 'SetMotoGroupDefualt') {
        const rawVal = readShadowLiteral(blocks, block.inputs?.VALUE);
        const rawAction = readShadowLiteral(blocks, block.inputs?.ACTION);
        detachLegacyChildren(blocks, block);
        const num = Number(rawVal);
        if ((rawVal !== null && num === 0) || /停止|stop/i.test(String(rawAction ?? ''))) {
          block.opcode = 'classroom5016_motorStop';
          block.inputs = {};
          block.fields = {};
        } else {
          const reverse = (Number.isFinite(num) && num < 0) || /反|後|back|reverse/i.test(String(rawAction ?? ''));
          const pct = Number.isFinite(num)
            ? Math.min(100, Math.round((Math.abs(num) / (Math.abs(num) > 100 ? 255 : 100)) * 100))
            : 60;
          block.opcode = 'classroom5016_motor';
          block.fields = {};
          block.inputs = {
            DIRECTION: addMenuShadow(blocks, blockId, 'classroom5016_menu_direction', 'direction', reverse ? '反轉' : '正轉'),
            SPEED: makeNumberInput(pct),
          };
        }
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetWS2812') {
        const rawNum = readShadowLiteral(blocks, block.inputs?.NUM);
        const rIn = block.inputs?.ColorR || makeNumberInput(0);
        const gIn = block.inputs?.ColorG || makeNumberInput(0);
        const bIn = block.inputs?.ColorB || makeNumberInput(0);
        const keep = new Set([rIn[1], gIn[1], bIn[1]].filter(x => typeof x === 'string'));
        detachLegacyChildren(blocks, block, keep);
        const isAll = rawNum === null || String(rawNum) === '-1' || /全|all/i.test(String(rawNum));
        if (isAll) {
          block.opcode = 'classroom5016_ledRGB';
          block.inputs = {R: rIn, G: gIn, B: bIn};
        } else {
          const parsedIdx = Number(rawNum);
          const oneBased = Number.isFinite(parsedIdx) ? Math.max(1, Math.min(8, parsedIdx + 1)) : 1;
          block.opcode = 'classroom5016_ledOneRGB';
          block.inputs = {INDEX: makeNumberInput(oneBased), R: rIn, G: gIn, B: bIn};
        }
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetLCDSymbol') {
        const mat = block.inputs?.MATRIX || makeStringInput('0'.repeat(64));
        detachLegacyChildren(blocks, block, new Set(typeof mat[1] === 'string' ? [mat[1]] : []));
        block.opcode = 'classroom5016_matrix';
        block.inputs = {BITS: mat};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetOLEDPrint') {
        const rowIn = block.inputs?.ROW || makeNumberInput(1);
        const txtIn = block.inputs?.CHAR || makeStringInput('Hello');
        const keep = new Set([rowIn[1], txtIn[1]].filter(x => typeof x === 'string'));
        detachLegacyChildren(blocks, block, keep);
        block.opcode = 'classroom5016_oled';
        block.inputs = {ROW: rowIn, TEXT: txtIn};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetOLEDClear') {
        detachLegacyChildren(blocks, block);
        block.opcode = 'classroom5016_oledClear';
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetBuzzer') {
        const rawFreq = readShadowLiteral(blocks, block.inputs?.FREQUENCY);
        const rawDur = readShadowLiteral(blocks, block.inputs?.DURATION);
        detachLegacyChildren(blocks, block);
        const seconds = Number.isFinite(Number(rawDur)) && Number(rawDur) > 10
          ? Number((Number(rawDur) / 1000).toFixed(2))
          : Number(rawDur) || 0.5;
        block.opcode = 'classroom5016_beep';
        block.fields = {};
        block.inputs = {
          NOTE: addMenuShadow(blocks, blockId, 'classroom5016_menu_notes', 'notes', closestNoteName(rawFreq)),
          SECONDS: makeNumberInput(seconds),
        };
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetBuzzerT2') {
        const rawFreq = readShadowLiteral(blocks, block.inputs?.FREQUENCY);
        detachLegacyChildren(blocks, block);
        block.opcode = 'classroom5016_tone';
        block.fields = {};
        block.inputs = {
          NOTE: addMenuShadow(blocks, blockId, 'classroom5016_menu_notes', 'notes', closestNoteName(rawFreq)),
        };
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'SetBuzzerSTOP') {
        detachLegacyChildren(blocks, block);
        block.opcode = 'classroom5016_silence';
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'GetUltrasoundExt' || shortOp === 'GetUltrasoundmsExt') {
        detachLegacyChildren(blocks, block);
        block.opcode = 'classroom5016_distance';
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'GetIlluminationSensor') {
        detachLegacyChildren(blocks, block);
        block.opcode = 'classroom5016_light';
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'GetTemperatureAndHumiditySensor') {
        const rawKind = String(readShadowLiteral(blocks, block.inputs?.VALUE) ?? '');
        detachLegacyChildren(blocks, block);
        block.opcode = /H|濕|溼|hum/i.test(rawKind) ? 'classroom5016_humidity' : 'classroom5016_temperature';
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else if (shortOp === 'GetAnalog') {
        const rawPin = String(readShadowLiteral(blocks, block.inputs?.PIN) ?? '').toUpperCase();
        detachLegacyChildren(blocks, block);
        if (rawPin === 'A1' || rawPin === '15') {
          block.opcode = 'classroom5016_y';
        } else if (rawPin === 'A6' || rawPin === '20') {
          block.opcode = 'classroom5016_hall';
        } else {
          block.opcode = 'classroom5016_x';
        }
        block.inputs = {};
        block.fields = {};
        usedExtensions.add('classroom5016');
        convertedCount++;
      } else {
        // Non-5016B legacy block: replace safely so Scratch VM loads the project cleanly
        warnings.push(block.opcode);
        detachLegacyChildren(blocks, block);
        const isReporter = block.parent && blocks[block.parent] &&
          Object.values(blocks[block.parent].inputs || {}).some(t => Array.isArray(t) && t.includes(blockId));
        if (isReporter) {
          block.opcode = 'operator_add';
          block.inputs = {NUM1: makeNumberInput(0), NUM2: makeNumberInput(0)};
          block.fields = {};
        } else {
          block.opcode = 'control_wait';
          block.inputs = {DURATION: makeNumberInput(0)};
          block.fields = {};
        }
      }
    }

    // Prune orphaned legacy menu shadow blocks
    for (const [id, b] of Object.entries(blocks)) {
      if (b?.opcode && /^NKNU(IO|IOT|ML)?_menu_/.test(b.opcode)) {
        delete blocks[id];
      }
    }
  }

  project.extensions = [...usedExtensions];
  return {
    project,
    convertedCount,
    warnings: [...new Set(warnings)],
  };
}

export async function migrateProjectInput(input) {
  if (!input) return {input, convertedCount: 0, warnings: []};

  // JSON string
  if (typeof input === 'string') {
    const parsed = JSON.parse(input);
    const res = migrateProjectJSON(parsed);
    return {...res, input: JSON.stringify(res.project)};
  }

  // Plain object
  if (typeof input === 'object' && !(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input) && !(typeof Blob !== 'undefined' && input instanceof Blob)) {
    const res = migrateProjectJSON(input);
    return {...res, input: res.project};
  }

  // Binary .sb3 archive or JSON bytes
  const bytes = typeof Blob !== 'undefined' && input instanceof Blob
    ? new Uint8Array(await input.arrayBuffer())
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);

  // ZIP header PK\x03\x04
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = await JSZip.loadAsync(bytes);
    const projectEntry = zip.file('project.json');
    if (!projectEntry) return {input, convertedCount: 0, warnings: []};
    const rawJson = JSON.parse(await projectEntry.async('string'));
    const {project, convertedCount, warnings} = migrateProjectJSON(rawJson);
    if (convertedCount === 0 && warnings.length === 0 &&
        !(rawJson.extensions || []).some(e => LEGACY_EXTENSIONS.has(e))) {
      return {input, convertedCount: 0, warnings: []};
    }
    zip.file('project.json', JSON.stringify(project));
    const outBuffer = await zip.generateAsync({type: 'arraybuffer', compression: 'DEFLATE'});
    return {input: outBuffer, project, convertedCount, warnings};
  }

  // UTF-8 JSON bytes
  const text = new TextDecoder().decode(bytes);
  const parsed = JSON.parse(text);
  const res = migrateProjectJSON(parsed);
  return {...res, input: new TextEncoder().encode(JSON.stringify(res.project)).buffer};
}
