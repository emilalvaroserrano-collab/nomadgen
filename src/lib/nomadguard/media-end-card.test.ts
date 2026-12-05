import assert from "node:assert/strict";
import { test } from "node:test";
import { endCardPixels } from "./media-end-card.ts";
import { VIDEO_SIZE } from "./media-storyboard.ts";

test("end card produces a full-frame PPM with visible brand and CTA text", () => {
  const image = endCardPixels("NomadGuard", "Travel with confidence");
  const header = Buffer.from(
    `P6\n${VIDEO_SIZE.width} ${VIDEO_SIZE.height}\n255\n`,
  );
  assert.deepEqual(image.subarray(0, header.length), header);
  assert.equal(
    image.length - header.length,
    VIDEO_SIZE.width * VIDEO_SIZE.height * 3,
  );

  const rowLength = VIDEO_SIZE.width * 3;
  const brandRows = image.subarray(
    header.length + 835 * rowLength,
    header.length + 919 * rowLength,
  );
  const ctaRows = image.subarray(
    header.length + 1010 * rowLength,
    header.length + 1045 * rowLength,
  );
  assert.ok(brandRows.some((channel) => channel > 200));
  assert.ok(ctaRows.some((channel) => channel > 200));
});
