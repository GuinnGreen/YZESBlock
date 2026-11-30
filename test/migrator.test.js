import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { migrateProjectJSON, migrateProjectInput } from '../src/migrator.js';

test('migrateProjectJSON preserves classroom5016/classroomAI and converts legacy NKNU 5016B blocks', () => {
  const legacyProject = {
    targets: [
      {
        isStage: true,
        name: 'Stage',
        blocks: {
          b1: {
            opcode: 'NKNU_SetServo',
            next: 'b2',
            parent: null,
            inputs: {
              PIN: [1, 'm_pin'],
              VALUE: [1, [4, '120']],
            },
            fields: {},
            topLevel: true,
          },
          m_pin: {
            opcode: 'NKNU_menu_DigitalPins',
            parent: 'b1',
            inputs: {},
            fields: {DigitalPins: ['6', null]},
            shadow: true,
          },
          b2: {
            opcode: 'NKNU_SetWS2812',
            next: 'b3',
            parent: 'b1',
            inputs: {
              NUM: [1, [4, '-1']],
              ColorR: [1, [4, '255']],
              ColorG: [1, [4, '100']],
              ColorB: [1, [4, '0']],
            },
            fields: {},
          },
          b3: {
            opcode: 'NKNU_SetBuzzer',
            next: 'b4',
            parent: 'b2',
            inputs: {
              FREQUENCY: [1, [4, '262']],
              DURATION: [1, [4, '500']],
            },
            fields: {},
          },
          b4: {
            opcode: 'NKNU_GetUltrasoundExt',
            next: null,
            parent: null,
            inputs: {},
            fields: {},
            topLevel: true,
          },
          b5: {
            opcode: 'classroomAI_classify',
            next: null,
            parent: null,
            inputs: {},
            fields: {},
            topLevel: true,
          },
          b6: {
            opcode: 'NKNU_SetDFPlayer',
            next: null,
            parent: null,
            inputs: {},
            fields: {},
            topLevel: true,
          },
        },
      },
    ],
    extensions: ['NKNU', 'NKNUIOT', 'classroomAI'],
  };

  const {project, convertedCount, warnings} = migrateProjectJSON(legacyProject);
  const blocks = project.targets[0].blocks;

  assert.equal(convertedCount, 4);
  assert.deepEqual(warnings, ['NKNU_SetDFPlayer']);
  assert.deepEqual(project.extensions.sort(), ['classroom5016', 'classroomAI']);
  assert.equal(blocks.m_pin, undefined, 'orphaned NKNU menu shadow removed');

  assert.equal(blocks.b1.opcode, 'classroom5016_servo');
  assert.deepEqual(blocks.b1.inputs.ANGLE, [1, [4, '120']]);

  assert.equal(blocks.b2.opcode, 'classroom5016_ledRGB');
  assert.deepEqual(blocks.b2.inputs.R, [1, [4, '255']]);

  assert.equal(blocks.b3.opcode, 'classroom5016_beep');
  assert.deepEqual(blocks.b3.inputs.SECONDS, [1, [4, '0.5']]);

  assert.equal(blocks.b4.opcode, 'classroom5016_distance');
  assert.equal(blocks.b5.opcode, 'classroomAI_classify');
  assert.equal(blocks.b6.opcode, 'control_wait');
});

test('migrateProjectInput rewrites legacy .sb3 zip archives while preserving other zip entries', async () => {
  const zip = new JSZip();
  zip.file('project.json', JSON.stringify({
    targets: [{
      isStage: true,
      name: 'Stage',
      blocks: {
        oled1: {
          opcode: 'NKNU_SetOLEDPrint',
          parent: null,
          next: null,
          inputs: {ROW: [1, [4, '2']], CHAR: [1, [10, 'YZES']]},
          fields: {},
          topLevel: true,
        },
      },
    }],
    extensions: ['NKNU'],
  }));
  zip.file('classroom-ai/metadata.json', '{"labels":["A","B"]}');
  const sb3 = await zip.generateAsync({type: 'uint8array'});

  const migrated = await migrateProjectInput(sb3);
  assert.equal(migrated.convertedCount, 1);

  const checkZip = await JSZip.loadAsync(migrated.input);
  const updatedJson = JSON.parse(await checkZip.file('project.json').async('string'));
  assert.equal(updatedJson.targets[0].blocks.oled1.opcode, 'classroom5016_oled');
  assert.deepEqual(updatedJson.extensions, ['classroom5016']);
  assert.equal(await checkZip.file('classroom-ai/metadata.json').async('string'), '{"labels":["A","B"]}');
});
