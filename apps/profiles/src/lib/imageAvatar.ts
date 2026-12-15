// The avatar as next/og can draw it. Its renderer decodes PNG and JPEG only, while
// uploaded avatars are WebP; handing it one draws nothing at all. So the image routes
// embed a PNG/JPEG avatar as a data URL and fall back to the initials otherwise.

const DRAWABLE_TYPES = new Set(["image/png", "image/jpeg"]);
/** Well above a real avatar (the API caps uploads at 300KB); bounds a hostile response. */
const MAX_AVATAR_BYTES = 2_000_000;
const MAX_AVATAR_EDGE = 2_048;
const MAX_AVATAR_PIXELS = 4_000_000;
const AVATAR_TIMEOUT_MS = 5_000;

export function isDrawableAvatarType(contentType: string | null): boolean {
  return DRAWABLE_TYPES.has((contentType ?? "").split(";")[0]!.trim().toLowerCase());
}

function pngDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  if (bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  if (bytes.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    let marker = bytes[offset + 1]!;
    while (marker === 0xff) {
      offset += 1;
      marker = bytes[offset + 1]!;
    }
    offset += 2;
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (offset + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    const isStartOfFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isStartOfFrame) {
      if (length < 7) return null;
      return { height: bytes.readUInt16BE(offset + 3), width: bytes.readUInt16BE(offset + 5) };
    }
    offset += length;
  }
  return null;
}

function hasSafeDimensions(dimensions: { width: number; height: number } | null): boolean {
  if (!dimensions) return false;
  const { width, height } = dimensions;
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_AVATAR_EDGE &&
    height <= MAX_AVATAR_EDGE &&
    width * height <= MAX_AVATAR_PIXELS
  );
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // A body that cannot be cancelled is already unusable.
  }
}

/** Reads at most MAX_AVATAR_BYTES, so a hostile body is never buffered whole. */
async function readBounded(body: ReadableStream<Uint8Array> | null): Promise<Buffer | null> {
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_AVATAR_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/** A data URL next/og can draw, or null to draw the initials instead. */
export async function drawableAvatar(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS) });
    const type = response.headers.get("content-type");
    if (!response.ok || !isDrawableAvatarType(type)) {
      await discardBody(response);
      return null;
    }
    const normalizedType = type!.split(";")[0]!.trim().toLowerCase();
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_AVATAR_BYTES) {
      await discardBody(response);
      return null;
    }
    const bytes = await readBounded(response.body);
    if (!bytes || bytes.byteLength === 0) return null;
    const dimensions =
      normalizedType === "image/png" ? pngDimensions(bytes) : jpegDimensions(bytes);
    if (!hasSafeDimensions(dimensions)) return null;
    return `data:${normalizedType};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  }
}
