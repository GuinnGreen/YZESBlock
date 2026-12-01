import test from 'node:test';
import assert from 'node:assert/strict';
import { SimulatorTransport } from '../src/simulator/simulator-transport.js';
import { BoardSession } from '../src/transport/board-session.js';
import { Board } from '../src/board.js';

test('SimulatorTransport executes full 5016B protocol including Chinese OLED S 60 and sensor sliders', async () => {
  const sim = new SimulatorTransport();
  const session = new BoardSession({simulatorTransport: sim});
  await session.connectSimulator();

  const board = new Board(session.request);
  board.firmwareBlocked = false;
  board.oledBitmap = true;
  // Synthetic 16px tall bitmap renderer: top page = 0xAA on col 0, bottom page = 0x55 on col 0
  board.renderText = () => {
    const p0 = new Uint8Array(128);
    const p1 = new Uint8Array(128);
    p0[0] = 0xaa;
    p1[0] = 0x55;
    return {pages: [p0, p1], clipped: false};
  };

  // LEDs & brightness
  await board.led(0, '#ff8000');
  await board.led(2, '#00ff00');
  assert.deepEqual(sim.getState().leds[0], [255, 128, 0]);
  assert.deepEqual(sim.getState().leds[1], [0, 255, 0]);

  // 8x8 Matrix
  await board.matrix('1'.repeat(8) + '0'.repeat(56));
  assert.equal(sim.getState().matrixRows[0], 0xff);
  assert.equal(sim.getState().matrixRows[1], 0x00);

  // ASCII OLED & Chinese bitmap OLED
  await board.oled(1, 'YZES');
  let pixels = sim.getOledPixels();
  let topQuarterLit = 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 30; x++) topQuarterLit += pixels[y][x];
  assert(topQuarterLit > 15, 'ASCII text should light pixels in row 1');

  await board.oled(3, '億載國小');
  assert.equal(sim.getState().oledPages[2][0], 0xaa);
  assert.equal(sim.getState().oledPages[3][0], 0x55);

  await board.clearOLED();
  assert.equal(sim.getState().oledPages.every(p => p.every(b => b === 0)), true);

  // Servo, motor, buzzer, and emergency stop
  await board.servo(135);
  await board.motor('反轉', 50);
  await board.tone('中音 La');
  assert.equal(sim.getState().servoAngle, 135);
  assert(sim.getState().motorSpeed < 0);
  assert.equal(sim.getState().buzzerFreq, 440);

  await board.stop();
  assert.equal(sim.getState().motorSpeed, 0);
  assert.equal(sim.getState().buzzerFreq, 0);
  assert.equal(sim.getState().servoAngle, 135); // stop never moves servo

  // Sensors & ultrasonic no-echo
  sim.setSensor('distance', 18.4);
  sim.setSensor('temperature', 28.5);
  sim.setSensor('humidity', 68);
  sim.setSensor('light', 520);
  sim.setSensor('x', 900);
  sim.setSensor('y', 120);
  assert.equal(await board.read('joystickPressed'), false);
  sim.setSensor('joystickPressed', true);
  assert.equal(await board.read('joystickPressed'), true);
  sim.setSensor('joystickPressed', false);
  assert.equal(await board.read('joystickPressed'), false);
  sim.setSensor('hall', 640);

  assert.equal(await board.read('distance'), 18.4);
  assert.equal(await board.read('temperature'), 28.5);
  assert.equal(await board.read('humidity'), 68);
  assert.equal(await board.read('light'), 520);
  assert.equal(await board.read('x'), 900);
  assert.equal(await board.read('y'), 120);
  assert.equal(await board.read('hall'), 640);

  sim.setSensor('noEcho', true);
  assert.equal(await board.read('distance'), 999);
});
