// Draws text with the computer's own Traditional Chinese font and turns it into the column
// bytes the 128x32 OLED takes (firmware command S 60). The board stores no Chinese font.
export const OLED_WIDTH = 128, LINE_HEIGHT = 16;
// MingLiU carries hand-tuned 16-pixel bitmaps on Windows; the others are fallbacks.
const FONT = '16px "MingLiU", "細明體", "PMingLiU", "Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", sans-serif';
let canvas;
export function renderLine(text) {
  canvas ||= Object.assign(document.createElement("canvas"), { width: OLED_WIDTH * 2, height: LINE_HEIGHT });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#fff"; ctx.font = FONT; ctx.textBaseline = "middle";
  ctx.fillText(text, 0, LINE_HEIGHT / 2 + 1);
  const width = Math.ceil(ctx.measureText(text).width);
  const { data } = ctx.getImageData(0, 0, OLED_WIDTH, LINE_HEIGHT);
  const pages = [new Uint8Array(OLED_WIDTH), new Uint8Array(OLED_WIDTH)];
  for (let y = 0; y < LINE_HEIGHT; y++)
    for (let x = 0; x < OLED_WIDTH; x++)
      // Anti-aliased edges: keep a pixel when it is at least 45 % lit.
      if (data[(y * OLED_WIDTH + x) * 4] >= 115) pages[y >> 3][x] |= 1 << (y & 7);
  return { pages, clipped: width > OLED_WIDTH };
}
