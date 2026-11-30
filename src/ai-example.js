// Render a clean Scratch-block visual example stack without mutating the student's project.
export function renderAIExample(Blocks, host, {label, speech}) {
  const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  if (Blocks?.getMainWorkspace) {
    const xml = `<xml><block type="event_whenflagclicked" x="16" y="16"><next>
      <block type="classroomAI_${speech ? 'micOn' : 'cameraOn'}"><next>
      <block type="control_forever"><statement name="SUBSTACK">
      <block type="classroomAI_classify"><next>
      <block type="control_if"><value name="CONDITION"><block type="operator_and">
        <value name="OPERAND1"><block type="operator_equals">
          <value name="OPERAND1"><block type="classroomAI_result"/></value>
          <value name="OPERAND2"><shadow type="text"><field name="TEXT">${escape(label)}</field></shadow></value>
        </block></value>
        <value name="OPERAND2"><block type="operator_gt">
          <value name="OPERAND1"><block type="classroomAI_confidence"/></value>
          <value name="OPERAND2"><shadow type="text"><field name="TEXT">80</field></shadow></value>
        </block></value>
      </block></value>
      <statement name="SUBSTACK"><block type="looks_say"><value name="MESSAGE"><block type="classroomAI_result"/></value></block></statement>
      <next><block type="control_wait"><value name="DURATION"><shadow type="math_positive_number"><field name="NUM">0.2</field></shadow></value></block></next>
      </block></next></block></statement></block></next></block></next></block></xml>`;
    const previous = Blocks.getMainWorkspace();
    const mount = document.createElement('div');
    mount.style.cssText = 'position:absolute;left:0;top:0;width:1400px;height:900px;visibility:hidden;pointer-events:none';
    host.append(mount);
    let workspace;
    try {
      workspace = Blocks.inject(mount, {readOnly:true, scrollbars:false, sounds:false, zoom:{startScale:1}, media:previous.options.pathToMedia});
      Blocks.Xml.domToWorkspace(Blocks.Xml.textToDom(xml), workspace);
      const bounds = workspace.getBlocksBoundingBox();
      const svg = mount.querySelector('svg').cloneNode(true);
      const canvas = svg.querySelector('.blocklyBlockCanvas');
      canvas.removeAttribute('transform');
      svg.querySelectorAll('.blocklyBubbleCanvas, .blocklyMainBackground, .blocklyScrollbarHorizontal, .blocklyScrollbarVertical').forEach(el=>el.remove());
      svg.setAttribute('viewBox', `${bounds.x - 12} ${bounds.y - 12} ${bounds.width + 24} ${bounds.height + 24}`);
      svg.removeAttribute('width'); svg.removeAttribute('height');
      svg.setAttribute('class', 'yzes-example-svg');
      svg.style.cssText = 'position:static;display:block;width:100%;height:auto;overflow:hidden;pointer-events:none';
      svg.setAttribute('role','img');
      svg.setAttribute('aria-label',`辨識積木範例：開啟${speech?'麥克風':'攝影機'}，重複辨識，結果為 ${label} 且信心度超過 80 時說出結果，每次等待 0.2 秒。`);
      host.append(svg);
      return;
    } finally {
      workspace?.dispose(); mount.remove();
      Blocks.mainWorkspace = previous;
    }
  }

  // Pure standalone SVG fallback for encapsulated Scratch GUI builds
  const deviceText = speech ? '開啟麥克風' : '開啟攝影機';
  const safeLabel = escape(label);
  const rows = [
    {y: 10, x: 10, w: 220, fill: '#e8daa2', stroke: '#af9b60', text: '當 綠旗 被點擊'},
    {y: 46, x: 10, w: 200, fill: '#cec9e6', stroke: '#958bb4', text: deviceText},
    {y: 82, x: 10, w: 430, fill: '#e6c5a6', stroke: '#b58b65', text: '重複無限次'},
    {y: 118, x: 28, w: 220, fill: '#cec9e6', stroke: '#958bb4', text: '辨識一次並等待'},
    {y: 154, x: 28, w: 400, fill: '#e6c5a6', stroke: '#b58b65', text: `如果 (辨識結果 = "${safeLabel}") 且 (辨識信心度 > 80) 那麼`},
    {y: 190, x: 46, w: 240, fill: '#cfc1de', stroke: '#9b84b3', text: '說出 (辨識結果)'},
    {y: 226, x: 28, w: 200, fill: '#e6c5a6', stroke: '#b58b65', text: '等待 0.2 秒'},
  ];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 460 272');
  svg.setAttribute('class', 'yzes-example-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `辨識積木範例：${deviceText}，重複辨識，結果為 ${label} 且信心度超過 80 時說出結果，每次等待 0.2 秒。`);
  svg.innerHTML = rows.map(r => `
    <g transform="translate(${r.x}, ${r.y})">
      <rect class="blocklyPath" width="${r.w}" height="32" rx="6" fill="${r.fill}" stroke="${r.stroke}" stroke-width="1.5"/>
      <text x="12" y="21" fill="#2c3a35" font-size="13" font-weight="600" font-family="system-ui, sans-serif">${r.text}</text>
    </g>
  `).join('');
  host.append(svg);
}
