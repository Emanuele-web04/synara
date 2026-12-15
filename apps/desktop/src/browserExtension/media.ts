import { randomUUID } from "node:crypto";
import { realpath, writeFile, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readPage, evaluate, elementContext, captureScreenshot, type CdpLink } from "./cdp.ts";

function decode(PNG: typeof import("pngjs").PNG, encoded: string) {
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 24 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 4_194_304)
    throw new Error("Use a smaller viewport for image comparison.");
  return PNG.sync.read(bytes);
}
// Paint into a copy of the screenshot on the desktop. No DOM overlays, page
// mutations, or transfer of captured pixels back to the website.
export async function labelViewport(link: CdpLink, tabId: number) {
  const page = await readPage(link, tabId);
  const contextId = await elementContext(link, tabId);
  const locate = () =>
    evaluate<{
      width: number;
      height: number;
      points: Array<{ ref: string; x: number; y: number }>;
    }>(
      link,
      tabId,
      `(()=>{
   const state=globalThis[Symbol.for("synara.browser.refs")];
   const points=[];
   for(const ref of ${JSON.stringify(page.elements.map((item) => item.ref))}){
     const node=state?.refs.get(ref)?.deref();
     if(!node?.isConnected||node.ownerDocument!==document)continue;
     const box=node.getBoundingClientRect();
     const x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
     if(x<0||x>=innerWidth||y<0||y>=innerHeight||!node.contains(node.getRootNode().elementFromPoint(x,y)))continue;
     points.push({ref,x,y});
   }
   return {width:innerWidth,height:innerHeight,points};
 })()`,
      { contextId },
    );
  const viewport = await locate();
  const { data } = await captureScreenshot(link, tabId);
  if (JSON.stringify(viewport) !== JSON.stringify(await locate()))
    throw new Error("Viewport changed while labeling.");
  const { PNG } = await import("pngjs");
  const image = decode(PNG, data);
  const labels: Array<{ index: number; ref: string; x: number; y: number }> = [];
  // Three-by-five glyphs, most significant bit first.
  const digits = [
    0b111101101101111, 0b010110010010111, 0b111001111100111, 0b111001111001111, 0b101101111001001,
    0b111100111001111, 0b111100111101111, 0b111001010010010, 0b111101111101111, 0b111101111001111,
  ];
  for (const point of viewport.points) {
    const index = labels.length + 1;
    const text = String(index);
    const width = text.length * 8 + 4;
    const left = Math.max(
      0,
      Math.min(
        image.width - width,
        Math.round((point.x * image.width) / viewport.width) - Math.floor(width / 2),
      ),
    );
    const top = Math.max(
      0,
      Math.min(image.height - 16, Math.round((point.y * image.height) / viewport.height) - 8),
    );
    if (image.width < width || image.height < 16) break;
    for (let row = 0; row < 16; row++) {
      for (let col = 0; col < width; col++) {
        const x = Math.floor((col - 3) / 2),
          y = Math.floor((row - 3) / 2);
        const bits = digits[Number(text[Math.floor(x / 4)])] ?? 0;
        const ink =
          x >= 0 && x % 4 < 3 && y >= 0 && y < 5 && (bits & (1 << (14 - y * 3 - (x % 4)))) !== 0;
        image.data.writeUInt32BE(
          ink ? 0xffffffff : 0x253fcfff,
          ((top + row) * image.width + left + col) * 4,
        );
      }
    }
    labels.push({ index, ...point });
  }
  return { data: PNG.sync.write(image).toString("base64"), labels };
}

export async function compareScreenshots(before: string, after: string) {
  const { PNG } = await import("pngjs");
  const a = decode(PNG, before);
  const b = decode(PNG, after);
  if (a.width !== b.width || a.height !== b.height)
    throw new Error("Viewport changed. Reset the baseline.");
  let changedPixels = 0;
  for (let offset = 0; offset < b.data.length; offset += 4) {
    if (a.data.readUInt32LE(offset) !== b.data.readUInt32LE(offset)) {
      changedPixels++;
      b.data.writeUInt32LE(0xff6633ff, offset);
    } else {
      b.data.writeUInt8(96, offset + 3);
    }
  }
  return {
    changedPixels,
    totalPixels: b.width * b.height,
    data: PNG.sync.write(b).toString("base64"),
  };
}

export async function saveArtifact(
  root: string | undefined,
  extension: "webm" | "pdf",
  data: Buffer,
  signal: AbortSignal,
) {
  if (!root || !isAbsolute(root) || !data.length || data.length > 32 * 1024 * 1024)
    throw new Error("A workspace and a non-empty capture up to 32 MiB are required.");
  const name = "synara-browser-" + randomUUID() + "." + extension;
  const path = join(await realpath(root), name);
  signal.throwIfAborted();
  try {
    await writeFile(path, data, { mode: 0o600, flag: "wx", signal });
    signal.throwIfAborted();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST")
      await rm(path, { force: true }).catch(() => undefined);
    throw error;
  }
  return { path: name, bytes: data.length };
}

// Chromium returns self-contained VP8 keyframes in lossy WebP. Mux them
// directly, avoiding an external encoder and a second decode/encode pass.
export async function recordTab(
  link: CdpLink,
  tabId: number,
  seconds: number,
  signal: AbortSignal,
) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
    throw new Error("Record for 1 to 30 seconds.");
  const { Output, BufferTarget, WebMOutputFormat, EncodedVideoPacketSource, EncodedPacket } =
    await import("mediabunny");
  const target = new BufferTarget();
  const output = new Output({ format: new WebMOutputFormat(), target });
  const source = new EncodedVideoPacketSource("vp8");
  output.addVideoTrack(source);
  await output.start();
  const started = performance.now();
  let size = 0,
    dimensions = "",
    frames = 0;
  try {
    while (performance.now() - started < seconds * 1000) {
      const at = performance.now();
      const shot = await captureScreenshot(link, tabId, {}, "webp");
      const bytes = Buffer.from(shot.data, "base64");
      size += bytes.length;
      if (size > 30 * 1024 * 1024 || bytes.toString("ascii", 8, 12) !== "WEBP")
        throw new Error("Unsupported image or recording too large.");
      // A VP8X header or color profile may precede the image chunk.
      let offset = 12;
      while (offset + 8 <= bytes.length && bytes.toString("ascii", offset, offset + 4) !== "VP8 ") {
        const length = bytes.readUInt32LE(offset + 4);
        offset += 8 + length + (length % 2);
      }
      if (offset + 18 > bytes.length) throw new Error("Chromium did not return a VP8 image.");
      const length = bytes.readUInt32LE(offset + 4);
      if (length < 10 || length > bytes.length - offset - 8)
        throw new Error("Truncated WebP image.");
      const data = bytes.subarray(offset + 8, offset + 8 + length);
      const codedWidth = data.readUInt16LE(6) & 16383;
      const codedHeight = data.readUInt16LE(8) & 16383;
      const current = codedWidth + "x" + codedHeight;
      if (dimensions && current !== dimensions)
        throw new Error("The viewport changed during recording.");
      dimensions = current;
      await source.add(new EncodedPacket(data, "key", (at - started) / 1000, 0.2), {
        decoderConfig: { codec: "vp8", codedWidth, codedHeight },
      });
      frames++;
      await delay(Math.max(0, 200 - (performance.now() - at)), undefined, { signal });
    }
    await output.finalize();
    if (!target.buffer) throw new Error("Recording failed.");
    return { data: Buffer.from(target.buffer), frames, dimensions };
  } finally {
    if (output.state === "started") await output.cancel();
  }
}
