export function createPreview(app) {
  const panel = document.createElement('aside');
  panel.id = 'yzes-ai-preview'; panel.hidden = true;
  panel.setAttribute('aria-label', 'AI 辨識預覽');
  const title = document.createElement('h3'); title.textContent = 'AI 辨識預覽';
  const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.autoplay = true;
  const state = document.createElement('p'); state.setAttribute('role','status');
  const result = document.createElement('strong');
  const bars = document.createElement('div'); bars.className = 'yzes-ai-scores';
  const time = document.createElement('small');
  const actions = document.createElement('div'); actions.className = 'yzes-preview-actions';
  const start = document.createElement('button'); start.textContent = '開始測試辨識';
  const stop = document.createElement('button'); stop.textContent = '停止測試';
  const hide = document.createElement('button'); hide.textContent = '收起';
  let epoch=0, running=false, stopping=false, opening=false, lastError='';
  const halt = async () => { epoch++; running=false; stopping=true; app.ai.stop(); update(); try { await app.media.stop(); } finally { stopping=false; update(); } };
  start.onclick = async () => {
    if (running || stopping) return;
    if (app.flashing || app.firmware?.busy) return app.notify('韌體更新中，請等待完成。');
    if (app.vm.runtime.threads.some(t => !t.updateMonitor)) return app.notify('請先停止積木，再測試模型。');
    if (!app.ai.model) return app.notify('請先載入模型。');
    const token=++epoch; lastError=''; running=true;update();
    try {
      opening=true;update();
      try {
        if (app.ai.model.type === '聲音') await app.media.microphoneOn(app.ai.model);
        else await app.media.cameraOn();
      } finally { opening=false; }
      while (running && token===epoch) {
        await app.ai.classify();
        await new Promise(r=>setTimeout(r,150));
      }
    } catch(e) { if (token===epoch) { lastError=e.message; await halt(); if (e.cameraOpenFailed) app.ui.cameraError(e, () => { if (!panel.hidden) start.onclick(); }); } }
    finally { if(token===epoch){running=false;update();} }
  };
  stop.textContent = "停止測試並關閉裝置";
  stop.onclick=halt;
  hide.textContent='關閉預覽';
  hide.onclick=async()=>{await halt();panel.hidden=true;video.srcObject=null;};
  const example=document.createElement('button');example.textContent='下一步：查看積木範例';example.onclick=()=>app.ui.aiExample();
  actions.append(start,stop,example,hide);panel.append(title,video,state,result,bars,time,actions);document.body.append(panel);
  let rowLabels, rows = [];
  const setText = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  function update() {
    if(panel.hidden)return;
    const ai=app.ai;
    start.disabled=running || stopping;stop.disabled=stopping || (!running && !app.media.video.srcObject && !app.media.mic);example.disabled=stopping;
    setText(start,`${ai.lastUpdated?'再次':'開始'}試辨識`);
    panel.classList.toggle('is-stopped', !running && !ai.recognizing); 
    setText(state,`模型：${ai.model?'已載入':'尚未載入'} · ${ai.model?.type==='聲音'?'麥克風':'攝影機'}：${(ai.model?.type==='聲音'?app.media.mic:app.media.video.srcObject)?'已開啟':'已關閉'}\n${lastError ? '無法開始：'+lastError : stopping?'正在關閉裝置…':running&&opening?`正在開啟${ai.model?.type==='聲音'?'麥克風':'攝影機'}…若瀏覽器詢問，請按「允許」`:running?'持續測試中':ai.recognizing?'辨識中…':ai.status}`);
    const stream=app.media.video.srcObject;
    if(video.srcObject!==stream){video.srcObject=stream;if(stream)video.play().catch(()=>{});}
    video.hidden=!stream || ai.model?.type==='聲音';
    setText(result,ai.result?`${!running && !ai.recognizing?'上次結果：':''}${ai.result}　${ai.confidence}%`:'尚未取得辨識結果');
    if (rowLabels !== ai.model?.labels) {
      rowLabels = ai.model?.labels;
      rows = (rowLabels || []).map(label => {
        const row=document.createElement('label'), text=document.createElement('span'), meter=document.createElement('meter');
        meter.min=0;meter.max=100;meter.setAttribute('aria-label',label);row.append(text,meter);
        return {label,row,text,meter,score:null};
      });
      bars.replaceChildren(...rows.map(entry=>entry.row));
    }
    for(const entry of rows) {
      const score=ai.score(entry.label);
      if(entry.score!==score){entry.score=score;entry.text.textContent=entry.label+'　'+score+'%';entry.meter.value=score;}
    }
    setText(time,ai.lastUpdated?`最後更新 ${new Date(ai.lastUpdated).toLocaleTimeString()} · 單次耗時 ${Math.round(ai.inferenceMs)} ms`:'讀取結果積木不會自行啟動辨識。');
  }
  app.vm.runtime.on('PROJECT_STOP_ALL',()=>{epoch++;running=false;update();});
  setInterval(update,500);
  return {show(startNow=false){panel.hidden=false;update();if(startNow)start.onclick();},async finish(){await halt();panel.hidden=true;video.srcObject=null;},update};
}
