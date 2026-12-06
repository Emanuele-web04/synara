import {
  ATTACHMENT_THUMBNAIL_MAX_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { createComposerImageThumbnail, prepareComposerImageFile } from "./composerImagePreparation";

function canvasBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Canvas encode failed."))),
      type,
    );
  });
}

async function highDetailPng(name: string, transparent: boolean): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 2_560;
  canvas.height = 2_560;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");
  const pixels = context.createImageData(canvas.width, canvas.height);
  let state = 0x12345678;
  for (let index = 0; index < pixels.data.length; index += 4) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    pixels.data[index] = state & 0xff;
    pixels.data[index + 1] = (state >>> 8) & 0xff;
    pixels.data[index + 2] = (state >>> 16) & 0xff;
    pixels.data[index + 3] = transparent && index % 16 === 0 ? 128 : 255;
  }
  context.putImageData(pixels, 0, 0);
  return new File([await canvasBlob(canvas, "image/png")], name, { type: "image/png" });
}

/** A Retina-sized capture with text, panels and a gradient, like a real screenshot. */
async function screenshotLikePng(width: number, height: number): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#f4f1ea");
  gradient.addColorStop(1, "#d9e4f2");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#1f2933";
  context.fillRect(0, 0, Math.round(width * 0.18), height);
  context.font = "28px sans-serif";
  for (let row = 0; row < height / 40; row += 1) {
    context.fillStyle = row % 7 === 0 ? "#c2410c" : "#334155";
    context.fillText(
      `${row} const value = compute(${row * 17}) // screenshot line ${row}`,
      Math.round(width * 0.2),
      40 + row * 40,
    );
  }
  return new File([await canvasBlob(canvas, "image/png")], "Screenshot.png", {
    type: "image/png",
  });
}

describe("composer image preparation in Chromium", () => {
  it("makes a small transcript thumbnail of a screenshot", async () => {
    const imageCount = 20;
    const results: Array<{ label: string; source: File; thumbnail: Blob; ms: number }> = [];
    for (const [label, source] of [
      ["screenshot 2880x1800", await screenshotLikePng(2_880, 1_800)],
      ["noise 2560x2560", await highDetailPng("Noise.png", false)],
    ] as const) {
      const startedAt = performance.now();
      const thumbnail = await createComposerImageThumbnail(source);
      const ms = performance.now() - startedAt;
      if (!thumbnail) throw new Error(`No thumbnail for ${label}`);
      const bitmap = await createImageBitmap(thumbnail);
      // The height follows from the width, so it may round up by one pixel.
      expect(Math.min(bitmap.width, bitmap.height)).toBeLessThanOrEqual(257);
      expect(Math.max(bitmap.width, bitmap.height)).toBeLessThanOrEqual(1_025);
      bitmap.close();
      expect(thumbnail.size).toBeLessThanOrEqual(ATTACHMENT_THUMBNAIL_MAX_BYTES);
      results.push({ label, source, thumbnail, ms });
    }
    for (const { label, source, thumbnail, ms } of results) {
      console.info(
        `[thumbnails] ${label}: original ${(source.size / 1024).toFixed(0)} KiB, thumbnail ${(thumbnail.size / 1024).toFixed(1)} KiB (${thumbnail.type}), ${ms.toFixed(0)} ms; ${imageCount} images: ${((source.size * imageCount) / 1024 / 1024).toFixed(1)} MiB -> ${((thumbnail.size * imageCount) / 1024).toFixed(0)} KiB`,
      );
    }
  });

  it.each([
    { width: 1_600, height: 900 },
    { width: 6_400, height: 400 },
  ])(
    "bounds a sideways EXIF JPEG ($width x $height) without stretching it",
    async ({ width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas is unavailable.");
      const pixels = context.createImageData(canvas.width, canvas.height);
      for (let index = 0; index < pixels.data.length; index += 1) {
        pixels.data[index] = index % 4 === 3 ? 255 : (index * 2_654_435_761) >>> 24;
      }
      context.putImageData(pixels, 0, 0);
      const jpeg = new Uint8Array(await (await canvasBlob(canvas, "image/jpeg")).arrayBuffer());
      // APP1 Exif segment with Orientation = 6 (rotate 90° clockwise to display).
      const exif = Uint8Array.from([
        0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00,
        0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      const source = new File([jpeg.subarray(0, 2), exif, jpeg.subarray(2)], "IMG_0001.jpg", {
        type: "image/jpeg",
      });
      const displayed = await createImageBitmap(source);
      expect(displayed.height).toBeGreaterThan(displayed.width);
      displayed.close();

      const thumbnail = await createComposerImageThumbnail(source);
      if (!thumbnail) throw new Error("No thumbnail for the rotated photo");
      const bitmap = await createImageBitmap(thumbnail);
      expect(bitmap.width).toBeLessThanOrEqual(256);
      expect(bitmap.height).toBeLessThanOrEqual(1_024);
      expect(bitmap.height / bitmap.width).toBeCloseTo(width / height, 1);
      bitmap.close();
    },
  );

  it("leaves small and unsupported images to the original", async () => {
    expect(
      await createComposerImageThumbnail(
        new File([new Uint8Array(1_024)], "a.png", { type: "image/png" }),
      ),
    ).toBeNull();
    expect(
      await createComposerImageThumbnail(
        new File([new Uint8Array(512 * 1024)], "a.gif", { type: "image/gif" }),
      ),
    ).toBeNull();
  });

  it("decodes and re-encodes a genuinely oversized clipboard PNG", async () => {
    const source = await highDetailPng("CleanShot@2x.png", true);
    expect(source.size).toBeGreaterThan(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);

    const prepared = await prepareComposerImageFile(source);

    expect(prepared.name).toBe("CleanShot@2x.webp");
    expect(prepared.type).toBe("image/webp");
    expect(prepared.size).toBeGreaterThan(0);
    expect(prepared.size).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
    const bitmap = await createImageBitmap(prepared);
    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = 1;
    sampleCanvas.height = 1;
    const sampleContext = sampleCanvas.getContext("2d");
    if (!sampleContext) throw new Error("Sample canvas is unavailable.");
    sampleContext.drawImage(bitmap, 0, 0, 1, 1, 0, 0, 1, 1);
    expect(sampleContext.getImageData(0, 0, 1, 1).data[3]).toBeLessThan(255);
    bitmap.close();
  });

  it("uses the faster JPEG encoder when a clipboard PNG is fully opaque", async () => {
    const source = await highDetailPng("CleanShot@2x.png", false);
    expect(source.size).toBeGreaterThan(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);

    const prepared = await prepareComposerImageFile(source);

    expect(prepared.name).toBe("CleanShot@2x.jpg");
    expect(prepared.type).toBe("image/jpeg");
    expect(prepared.size).toBeGreaterThan(0);
    expect(prepared.size).toBeLessThanOrEqual(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
  });
});
