// Interactive built-in 5016B simulator UI panel with live RGB strip, 8x8 LED matrix,
// 128x32 OLED canvas (ASCII + Traditional Chinese bitmap), Web Audio buzzer, servo/motor gauges,
// and interactive classroom sensor sliders.

export function createSimulatorPanel(simulator, {onClose = () => {}} = {}) {
  const root = document.createElement('section');
  root.id = 'yzes-simulator-panel';
  root.className = 'yzes-sim-panel';
  root.setAttribute('aria-label', '5016B 互動模擬器');
  root.hidden = true;

  let muted = false;
  let audioCtx = null;
  let oscillator = null;
  let gainNode = null;

  function syncAudio(freq) {
    if (muted || !freq || freq <= 0) {
      if (oscillator) {
        try { oscillator.stop(); oscillator.disconnect(); } catch {}
        oscillator = null;
      }
      return;
    }
    const AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextCtor) return;
    try {
      if (!audioCtx) audioCtx = new AudioContextCtor();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      if (!oscillator) {
        oscillator = audioCtx.createOscillator();
        gainNode = audioCtx.createGain();
        oscillator.type = 'triangle';
        gainNode.gain.value = 0.06;
        oscillator.connect(gainNode);
        gainNode.connect(audioCtx.destination);
        oscillator.start();
      }
      oscillator.frequency.setValueAtTime(freq, audioCtx.currentTime);
    } catch {
      // Ignore autoplay restriction until user interacts
    }
  }

  root.innerHTML = `
    <header class="yzes-sim-header">
      <div class="yzes-sim-title">
        <strong>5016B 互動模擬器</strong>
        <span>支援中文 OLED、燈條、矩陣與感測器即時測試</span>
      </div>
      <div class="yzes-sim-actions">
        <button type="button" class="yzes-sim-btn" data-action="mute">音效：開啟</button>
        <button type="button" class="yzes-sim-btn" data-action="reset">重設板子</button>
        <button type="button" class="yzes-sim-btn yzes-sim-close" data-action="close">收合</button>
      </div>
    </header>
    <div class="yzes-sim-body">
      <div class="yzes-sim-outputs">
        <div class="yzes-sim-card">
          <div class="yzes-sim-label">OLED 顯示器（128×32）</div>
          <canvas class="yzes-sim-oled" width="128" height="32"></canvas>
        </div>
        <div class="yzes-sim-card">
          <div class="yzes-sim-label">RGB 燈條（D4 · 1～8 顆）</div>
          <div class="yzes-sim-leds">
            ${Array.from({length: 8}, (_, i) => `<div class="yzes-sim-led" data-led="${i}"><span>${i + 1}</span></div>`).join('')}
          </div>
        </div>
        <div class="yzes-sim-row">
          <div class="yzes-sim-card">
            <div class="yzes-sim-label">8×8 LED 矩陣</div>
            <div class="yzes-sim-matrix">
              ${Array.from({length: 64}, (_, i) => `<span class="yzes-sim-dot" data-dot="${i}"></span>`).join('')}
            </div>
          </div>
          <div class="yzes-sim-card yzes-sim-actuators">
            <div class="yzes-sim-label">馬達與蜂鳴器</div>
            <div class="yzes-sim-stat"><span>伺服馬達（D6）</span><strong data-out="servo">90°</strong></div>
            <div class="yzes-sim-stat"><span>直流馬達（D2/D3）</span><strong data-out="motor">停止 (0%)</strong></div>
            <div class="yzes-sim-stat"><span>蜂鳴器（D8）</span><strong data-out="buzzer">靜音</strong></div>
          </div>
        </div>
      </div>
      <div class="yzes-sim-sensors">
        <div class="yzes-sim-label">感測器模擬控制（拖動滑桿即時改變讀值）</div>
        <label class="yzes-sim-slider">
          <span>超音波距離：<strong data-val="distance">25</strong> cm</span>
          <div class="yzes-sim-inline">
            <input type="range" min="2" max="400" step="1" value="25" data-sensor="distance">
            <label class="yzes-sim-check"><input type="checkbox" data-sensor="noEcho"> 無障礙(999)</label>
          </div>
        </label>
        <div class="yzes-sim-grid2">
          <label class="yzes-sim-slider">
            <span>溫度：<strong data-val="temperature">26.0</strong> °C</span>
            <input type="range" min="0" max="50" step="0.5" value="26" data-sensor="temperature">
          </label>
          <label class="yzes-sim-slider">
            <span>溼度：<strong data-val="humidity">55</strong> %</span>
            <input type="range" min="10" max="95" step="1" value="55" data-sensor="humidity">
          </label>
          <label class="yzes-sim-slider">
            <span>光照度：<strong data-val="light">300</strong> lx</span>
            <input type="range" min="0" max="2000" step="10" value="300" data-sensor="light">
          </label>
          <label class="yzes-sim-slider">
            <span>磁力感測：<strong data-val="hall">512</strong></span>
            <input type="range" min="0" max="1023" step="1" value="512" data-sensor="hall">
          </label>
          <label class="yzes-sim-slider">
            <span>搖桿 X：<strong data-val="x">512</strong></span>
            <input type="range" min="0" max="1023" step="1" value="512" data-sensor="x">
          </label>
          <label class="yzes-sim-slider">
            <span>搖桿 Y：<strong data-val="y">512</strong></span>
            <input type="range" min="0" max="1023" step="1" value="512" data-sensor="y">
          </label>
          <label><input type="checkbox" data-sensor="joystickPressed"> 搖桿按下</label>
        </div>
      </div>
    </div>
  `;

  const oledCanvas = root.querySelector('.yzes-sim-oled');
  const oledCtx = oledCanvas.getContext?.('2d');
  const ledNodes = Array.from(root.querySelectorAll('.yzes-sim-led'));
  const dotNodes = Array.from(root.querySelectorAll('.yzes-sim-dot'));
  const servoOut = root.querySelector('[data-out="servo"]');
  const motorOut = root.querySelector('[data-out="motor"]');
  const buzzerOut = root.querySelector('[data-out="buzzer"]');
  const muteBtn = root.querySelector('[data-action="mute"]');

  function render(state) {
    // 1. LEDs
    state.leds.forEach(([r, g, b], idx) => {
      const el = ledNodes[idx];
      if (!el) return;
      const lit = r > 0 || g > 0 || b > 0;
      el.style.background = lit ? `rgb(${r}, ${g}, ${b})` : '#2d3532';
      el.style.boxShadow = lit ? `0 0 10px rgba(${r}, ${g}, ${b}, 0.75)` : 'none';
    });

    // 2. 8x8 Matrix (MSB = col 0 .. LSB = col 7)
    for (let row = 0; row < 8; row++) {
      const byte = state.matrixRows[row];
      for (let col = 0; col < 8; col++) {
        const on = (byte & (0x80 >> col)) !== 0;
        const dot = dotNodes[row * 8 + col];
        if (dot) dot.classList.toggle('is-on', on);
      }
    }

    // 3. 128x32 OLED
    if (oledCtx) {
      const img = oledCtx.createImageData(128, 32);
      const data = img.data;
      for (let y = 0; y < 32; y++) {
        const page = state.oledPages[y >> 3];
        const mask = 1 << (y & 7);
        for (let x = 0; x < 128; x++) {
          const on = (page[x] & mask) !== 0;
          const offset = (y * 128 + x) * 4;
          data[offset] = on ? 142 : 18;
          data[offset + 1] = on ? 240 : 26;
          data[offset + 2] = on ? 255 : 28;
          data[offset + 3] = 255;
        }
      }
      oledCtx.putImageData(img, 0, 0);
    }

    // 4. Actuators
    servoOut.textContent = `${state.servoAngle}°`;
    if (state.motorSpeed === 0) {
      motorOut.textContent = '停止 (0%)';
    } else {
      const pct = Math.round((Math.abs(state.motorSpeed) / 255) * 100);
      motorOut.textContent = `${state.motorSpeed > 0 ? '正轉' : '反轉'} ${pct}%`;
    }
    buzzerOut.textContent = state.buzzerFreq > 0 ? `${state.buzzerFreq} Hz` : '靜音';
    syncAudio(state.buzzerFreq);

    // 5. Sensor labels
    for (const key of ['distance', 'temperature', 'humidity', 'light', 'hall', 'x', 'y']) {
      const label = root.querySelector(`[data-val="${key}"]`);
      if (!label) continue;
      if (key === 'distance' && state.sensors.noEcho) {
        label.textContent = '999 (無回波)';
      } else if (key === 'temperature') {
        label.textContent = Number(state.sensors[key]).toFixed(1);
      } else {
        label.textContent = String(Math.round(state.sensors[key]));
      }
    }
  }

  root.addEventListener('input', event => {
    const target = event.target;
    const sensorName = target.dataset?.sensor;
    if (!sensorName) return;
    if (target.type === 'checkbox') {
      simulator.setSensor(sensorName, target.checked);
    } else {
      simulator.setSensor(sensorName, Number(target.value));
    }
  });

  root.addEventListener('click', event => {
    const action = event.target.closest('button')?.dataset?.action;
    if (!action) return;
    if (action === 'mute') {
      muted = !muted;
      muteBtn.textContent = muted ? '音效：靜音' : '音效：開啟';
      syncAudio(simulator.buzzerFreq);
    } else if (action === 'reset') {
      simulator.reset();
    } else if (action === 'close') {
      root.hidden = true;
      syncAudio(0);
      onClose();
    }
  });

  const unsubscribe = simulator.onChange(render);
  render(simulator.getState());

  return {
    element: root,
    show() {
      root.hidden = false;
      render(simulator.getState());
    },
    hide() {
      root.hidden = true;
      syncAudio(0);
    },
    destroy() {
      unsubscribe();
      syncAudio(0);
      root.remove();
    },
  };
}
