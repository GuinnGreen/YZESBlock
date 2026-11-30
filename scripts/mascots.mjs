import fs from "node:fs/promises";
import crypto from "node:crypto";

// Transparent sprite sheets are shown through four equal SVG viewports.
// Every costume has the same centre so animation never shifts the sprite's position.
export async function buildMascots() {
  const targets = [],
    assets = [];
  for (const [variant, name, x] of [
    ["blue", "藍衣吉祥物", -90],
    ["pink", "粉紅衣吉祥物", 90],
  ]) {
    const idle = (
      await fs.readFile(`src/assets/yzes-mascot-${variant}.png`)
    ).toString("base64");
    const sheet = (
      await fs.readFile(`src/assets/yzes-mascot-${variant}-run.png`)
    ).toString("base64");
    const costumes = [];
    for (let frame = 0; frame < 5; frame++) {
      const tile = frame - 1;
      const image =
        frame === 0
          ? `<image width="180" height="180" preserveAspectRatio="xMidYMid meet" xlink:href="data:image/png;base64,${idle}"/>`
          : `<g clip-path="url(#frame)"><image x="${-(tile % 2) * 180}" y="${-Math.floor(tile / 2) * 180}" width="360" height="360" xlink:href="data:image/png;base64,${sheet}"/></g>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="180" height="180" viewBox="0 0 180 180"><defs><clipPath id="frame"><rect width="180" height="180"/></clipPath></defs>${image}</svg>`;
      const id = crypto.createHash("md5").update(svg).digest("hex");
      assets.push({ id, svg });
      costumes.push({
        assetId: id,
        name: frame === 0 ? "站立" : `跑步${frame}`,
        bitmapResolution: 1,
        md5ext: `${id}.svg`,
        dataFormat: "svg",
        rotationCenterX: 90,
        rotationCenterY: 90,
      });
    }
    const blocks = {
      runFlag: {
        opcode: "event_whenflagclicked",
        next: "runLoop",
        parent: null,
        inputs: {},
        fields: {},
        shadow: false,
        topLevel: true,
        x: 40,
        y: 40,
      },
      runLoop: {
        opcode: "control_forever",
        next: null,
        parent: "runFlag",
        inputs: { SUBSTACK: [2, "pose1"] },
        fields: {},
        shadow: false,
        topLevel: false,
      },
    };
    for (let frame = 1; frame <= 4; frame++) {
      blocks[`pose${frame}`] = {
        opcode: "looks_switchcostumeto",
        next: `wait${frame}`,
        parent: frame === 1 ? "runLoop" : `wait${frame - 1}`,
        inputs: { COSTUME: [1, `menu${frame}`] },
        fields: {},
        shadow: false,
        topLevel: false,
      };
      blocks[`menu${frame}`] = {
        opcode: "looks_costume",
        next: null,
        parent: `pose${frame}`,
        inputs: {},
        fields: { COSTUME: [`跑步${frame}`, null] },
        shadow: true,
        topLevel: false,
      };
      blocks[`wait${frame}`] = {
        opcode: "control_wait",
        next: frame === 4 ? null : `pose${frame + 1}`,
        parent: `pose${frame}`,
        inputs: { DURATION: [1, [4, "0.12"]] },
        fields: {},
        shadow: false,
        topLevel: false,
      };
    }
    targets.push({
      isStage: false,
      name,
      variables: {},
      lists: {},
      broadcasts: {},
      blocks,
      currentCostume: 0,
      costumes,
      sounds: [],
      volume: 100,
      visible: true,
      x,
      y: 0,
      size: 90,
      direction: 90,
      draggable: false,
      rotationStyle: "left-right",
    });
  }
  return { targets, assets };
}
