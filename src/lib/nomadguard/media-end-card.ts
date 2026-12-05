import { VIDEO_SIZE } from "./media-storyboard.ts";

const cardGlyphs: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14],
  1: [4, 12, 4, 4, 4, 4, 14],
  2: [14, 17, 1, 2, 4, 8, 31],
  3: [30, 1, 1, 14, 1, 1, 30],
  4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 16, 30, 1, 1, 30],
  6: [14, 16, 16, 30, 17, 17, 14],
  7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 1, 14],
  "?": [14, 17, 1, 2, 4, 0, 4],
};

export function endCardPixels(brand: string, cta: string) {
  const width = VIDEO_SIZE.width;
  const height = VIDEO_SIZE.height;
  const pixels = Buffer.alloc(width * height * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    pixels[offset] = 9;
    pixels[offset + 1] = 22;
    pixels[offset + 2] = 42;
  }
  const rect = (
    x: number,
    y: number,
    w: number,
    h: number,
    color: readonly [number, number, number],
  ) => {
    for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) {
      for (let col = Math.max(0, x); col < Math.min(width, x + w); col++) {
        const offset = (row * width + col) * 3;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      }
    }
  };
  const drawText = (text: string, y: number, scale: number) => {
    const characters = [...text.toUpperCase()].map((char) =>
      char === " " ? null : (cardGlyphs[char] ?? cardGlyphs["?"]),
    );
    const charWidth = 5 * scale;
    const gap = 2 * scale;
    const lineWidth = characters.length * (charWidth + gap) - gap;
    let x = Math.floor((width - lineWidth) / 2);
    for (const glyph of characters) {
      if (glyph) {
        glyph.forEach((bits, row) => {
          for (let col = 0; col < 5; col++) {
            if (bits & (1 << (4 - col))) {
              rect(
                x + col * scale,
                y + row * scale,
                scale,
                scale,
                [243, 247, 245],
              );
            }
          }
        });
      }
      x += charWidth + gap;
    }
  };
  rect(96, 720, width - 192, 4, [53, 211, 153]);
  rect(96, 1196, width - 192, 4, [53, 211, 153]);
  drawText(brand.slice(0, 18), 835, 12);
  drawText(cta.slice(0, 27), 1010, 5);
  return Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]);
}
