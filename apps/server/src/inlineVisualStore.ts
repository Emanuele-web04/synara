import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { INLINE_VISUAL_MAX_HTML_BYTES, InlineVisualId } from "@synara/contracts";
import { Schema } from "effect";

import { resolveAttachmentRelativePath } from "./attachmentPaths";
import { toSafeThreadAttachmentSegment } from "./attachmentStore";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "./privatePathPermissions";

/** The attachments route refuses this prefix so agent HTML is never served from the app origin */
export const INLINE_VISUALS_DIRECTORY = "visuals";

const isInlineVisualId = Schema.is(InlineVisualId);

export function inlineVisualThreadDirectory(input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
}): string | null {
  const threadSegment = toSafeThreadAttachmentSegment(input.threadId);
  if (!threadSegment) return null;
  return resolveAttachmentRelativePath({
    attachmentsDir: input.attachmentsDir,
    relativePath: `${INLINE_VISUALS_DIRECTORY}/${createHash("sha256").update(input.threadId).digest("hex")}`,
  });
}

export function inlineVisualFilePath(input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
  readonly visualId: string;
  readonly artifactOwner?: string;
}): string | null {
  if (!isInlineVisualId(input.visualId)) return null;
  const directory = inlineVisualThreadDirectory(input);
  if (directory === null) return null;
  if (input.artifactOwner !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(input.artifactOwner)) return null;
    return path.join(directory, "artifacts", input.artifactOwner, `${input.visualId}.json`);
  }
  return path.join(directory, `${input.visualId}.html`);
}

export async function writeInlineVisual(input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
  readonly visualId: string;
  readonly artifactOwner?: string;
  readonly html: string;
}): Promise<{ readonly filePath: string; readonly existed: boolean }> {
  const filePath = inlineVisualFilePath(input);
  if (filePath === null) {
    throw new Error("The visual could not be stored for this thread.");
  }
  const existed = await stat(filePath).then(
    (info) => info.isFile(),
    () => false,
  );
  await mkdir(path.dirname(filePath), { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, input.html, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  return { filePath, existed };
}

export async function readInlineVisual(input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
  readonly visualId: string;
  readonly artifactOwner?: string;
}): Promise<string | null> {
  const filePath = inlineVisualFilePath(input);
  if (filePath === null) return null;
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile() || info.size > INLINE_VISUAL_MAX_HTML_BYTES) return null;
  return readFile(filePath, "utf8");
}
