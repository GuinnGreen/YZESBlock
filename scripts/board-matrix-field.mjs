// scratch-gui ships Blockly inside its bundle. Install this adapter in each embedded
// Blockly instance so fields keep the same VM opcode, serialization and undo events.
export function addBoardMatrixField(source) {
  const hook = 'Blockly.Field.register("field_matrix",Blockly.FieldMatrix)';
  if (!source.includes(hook)) throw Error("Scratch matrix field registration missing");
  return source.replaceAll(hook, () => `((${installBoardMatrix.toString()})(Blockly),${hook})`);
}

function installBoardMatrix(Blockly) {
  const proto = Blockly.FieldMatrix.prototype;
  const nativeUpdate = proto.updateMatrix_;
  const nativeEditor = proto.showEditor_;
  function isBoard(field) {
    return field.matrix_?.length === 64 ||
      field.sourceBlock_?.getParent()?.type === "classroom5016_matrix";
  }

  proto.updateMatrix_ = function () {
    const nodes = this.ledThumbNodes_;
    if (isBoard(this) && nodes?.length === 25) {
      const group = nodes[0].parentNode;
      group.replaceChildren();
      this.ledThumbNodes_ = Array.from({length: 64}, (_, i) =>
        Blockly.utils.createSvgElement("rect", {
          x: (i % 8) * 3 + 1, y: Math.floor(i / 8) * 3 + 1,
          width: 2.5, height: 2.5, rx: 0.5,
        }, group));
    }
    nativeUpdate.call(this);
  };

  proto.showEditor_ = function () {
    if (!isBoard(this)) return nativeEditor.call(this);
    // Older 5×5 patterns occupy the top-left of the real display.
    if (this.matrix_.length === 25) {
      this.setValue(this.matrix_.match(/.{5}/g).map(row => row.padEnd(8, "0")).join("").padEnd(64, "0"));
    }
    const dropdown = Blockly.DropDownDiv;
    dropdown.hideWithoutAnimation();
    dropdown.clearContent();
    const content = dropdown.getContentDiv();
    const grid = document.createElement("div");
    grid.className = "yzes-matrix-grid";
    const cells = [];
    function refresh(bits) {
      cells.forEach((cell, i) => cell.setAttribute("aria-pressed", String(bits[i] === "1")));
    }
    const paint = (i, bit) => {
      const bits = this.getValue();
      this.setValue(bits.slice(0, i) + bit + bits.slice(i + 1));
      refresh(this.getValue());
    };
    for (let i = 0; i < 64; i++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.dataset.index = String(i);
      cell.setAttribute("aria-label", `第 ${Math.floor(i / 8) + 1} 列第 ${i % 8 + 1} 欄`);
      cell.onclick = event => {
        if (event.detail === 0) paint(i, this.getValue()[i] === "1" ? "0" : "1");
      };
      cells.push(cell);
      grid.append(cell);
    }
    let stroke;
    grid.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || event.target.dataset.index === undefined) return;
      const i = Number(event.target.dataset.index);
      stroke = this.getValue()[i] === "1" ? "0" : "1";
      grid.setPointerCapture(event.pointerId);
      paint(i, stroke);
    };
    grid.onpointermove = event => {
      if (!stroke || !grid.hasPointerCapture(event.pointerId)) return;
      const cell = document.elementFromPoint(event.clientX, event.clientY);
      if (cell?.parentNode === grid) paint(Number(cell.dataset.index), stroke);
    };
    grid.onlostpointercapture = () => { stroke = null; };
    content.append(grid);
    for (const [label, bit] of [["全亮", "1"], ["清空", "0"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.onclick = () => { this.setValue(bit.repeat(64)); refresh(this.getValue()); };
      content.append(button);
    }
    refresh(this.getValue());
    dropdown.setColour(this.sourceBlock_.getColour(), this.sourceBlock_.getColourTertiary());
    dropdown.setCategory(this.sourceBlock_.getCategory());
    dropdown.showPositionedByBlock(this, this.sourceBlock_);
  };
}
