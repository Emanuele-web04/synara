// 160 covers the largest avatar (size-20 / share card) at 2x without storing anything near the original photo.
const AVATAR_MAX_EDGE = 160;
const AVATAR_QUALITY = 0.82;

// Hard cap on the encoded string so a pathological image cannot blow the localStorage budget.
export const AVATAR_MAX_DATA_URL_LENGTH = 200_000;

export class AvatarImageError extends Error {}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      resolve(typeof reader.result === "string" ? reader.result : ""),
    );
    reader.addEventListener("error", () =>
      reject(new AvatarImageError("Could not read the selected file.")),
    );
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.addEventListener("load", () => resolve(img));
    img.addEventListener("error", () =>
      reject(new AvatarImageError("That file isn't a readable image.")),
    );
    img.src = src;
  });
}

export function avatarDataUrlToUpload(dataUrl: string): {
  bytes: string;
  contentType: "image/webp" | "image/jpeg";
} {
  const match = /^data:(image\/webp|image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) {
    throw new AvatarImageError("Could not encode that image for upload.");
  }
  return { bytes: match[2]!, contentType: match[1] as "image/webp" | "image/jpeg" };
}

// JPEG, not WebP: next/og draws public profile share images and decodes only PNG and JPEG, so WebP shows initials.
export async function compressAvatarImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new AvatarImageError("Please choose an image file.");
  }

  const sourceUrl = await readFileAsDataUrl(file);
  const img = await loadImage(sourceUrl);

  const sourceEdge = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  if (sourceEdge <= 0) {
    throw new AvatarImageError("That image has no pixels.");
  }
  const edge = Math.min(AVATAR_MAX_EDGE, sourceEdge);

  const canvas = document.createElement("canvas");
  canvas.width = edge;
  canvas.height = edge;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new AvatarImageError("Image compression isn't supported in this browser.");
  }

  const sx = ((img.naturalWidth || img.width) - sourceEdge) / 2;
  const sy = ((img.naturalHeight || img.height) - sourceEdge) / 2;
  // JPEG has no alpha: transparent pixels would otherwise encode as black.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, edge, edge);
  ctx.drawImage(img, sx, sy, sourceEdge, sourceEdge, 0, 0, edge, edge);

  const dataUrl = canvas.toDataURL("image/jpeg", AVATAR_QUALITY);

  if (dataUrl.length > AVATAR_MAX_DATA_URL_LENGTH) {
    throw new AvatarImageError("That image is too large even after compression.");
  }
  return dataUrl;
}
