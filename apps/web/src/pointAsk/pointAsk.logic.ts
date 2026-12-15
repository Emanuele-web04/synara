// FILE: pointAsk.logic.ts
// Purpose: Point and ask SynMate's pure parts: what the pointer was on, in words for the chip and
//          for SynMate, the message SynMate receives, and which of its thread's rows answer the ask.
// Layer: Web domain logic (no I/O)
// Exports: pointAskSource, buildPointAskPrompt, rowsAnsweringPointAsk, cycleMate, PointAskSource

import type { DesktopAppSnapCapture, Mate, MessageId } from "@synara/contracts";

import type { MateThreadRow } from "~/mates/mateThread.logic";
import { orderedMates } from "~/mates/matesState.logic";

/** The chip's words cap; SynMate gets the element's full (already bounded) text. */
const CHIP_DETAIL_MAX_CHARS = 72;

export interface PointAskSource {
  readonly appName: string | null;
  readonly appIconDataUrl: string | null;
  /** The text the pointer was on, in one short line, when the app could say. */
  readonly pointed: string | null;
  readonly selection?: "crop" | "lasso";
  readonly windowTitle: string | null;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text;
}

/**
 * The text under the pointer, in one line. A web page hit as a whole (browsers often answer that
 * way) reads as its title, which the window's title already says: that is no pointed text.
 */
function pointedText(capture: DesktopAppSnapCapture): string | null {
  const text = capture.pointer?.element?.text;
  if (!text) return null;
  const line = oneLine(text);
  const title = capture.sourceWindowTitle ? oneLine(capture.sourceWindowTitle) : null;
  return title && line.toLowerCase() === title.toLowerCase() ? null : line;
}

export function pointAskSource(capture: DesktopAppSnapCapture): PointAskSource {
  const pointed = pointedText(capture);
  const windowTitle = capture.sourceWindowTitle ? oneLine(capture.sourceWindowTitle) : "";
  return {
    appName: capture.sourceAppName,
    ...(capture.pointer?.selection ? { selection: capture.pointer.selection } : {}),
    appIconDataUrl: capture.sourceAppIconDataUrl,
    pointed: pointed ? clip(pointed, CHIP_DETAIL_MAX_CHARS) : null,
    windowTitle: windowTitle ? clip(windowTitle, CHIP_DETAIL_MAX_CHARS) : null,
  };
}

/**
 * The question as typed, then one plain line saying where the user pointed (the screenshot that
 * rides with it marks the spot). Plain words rather than a hidden block: the user sees exactly what
 * SynMate was told, in its chat.
 */
export function buildPointAskPrompt(
  question: string,
  capture: DesktopAppSnapCapture | null,
): string {
  const asked = question.trim();
  if (!capture) return asked;
  if (capture.pointer?.selection === "crop") {
    return `${asked}\n\nI selected the attached area of the screen.`;
  }
  if (capture.pointer?.selection === "lasso") {
    return `${asked}\n\nFocus on the area I marked in blue in the attached screenshot.`;
  }
  const app = capture.sourceAppName?.trim() || null;
  const title = capture.sourceWindowTitle?.trim() || null;
  const where = [app, title && title !== app ? title : null].filter(Boolean).join(" · ");
  const pointed = pointedText(capture);
  const lines: string[] = [];
  if (pointed) {
    lines.push(where ? `Pointing at “${pointed}” in ${where}.` : `Pointing at “${pointed}”.`);
  } else if (where) {
    lines.push(
      capture.pointer
        ? `Pointing at ${where} (marked in the screenshot).`
        : `Asking about ${where} (in the screenshot).`,
    );
  }
  const selected = capture.pointer?.selectedText?.trim();
  if (selected) lines.push(`Selected: “${selected}”`);
  return lines.length > 0 ? `${asked}\n\n${lines.join("\n")}` : asked;
}

/** SynMate's rows from the ask's own message on; null until that message reaches the thread. */
export function rowsAnsweringPointAsk(
  rows: readonly MateThreadRow[],
  messageId: MessageId,
): readonly MateThreadRow[] | null {
  const index = rows.findIndex((row) => row.kind === "message" && row.message.id === messageId);
  return index === -1 ? null : rows.slice(index);
}

/**
 * The mate Tab moves to: the order the mate list shows (main, pinned, others), wrapping
 * at either end. A recipient that is no longer listed restarts from the main mate.
 */
export function cycleMate(
  mates: readonly Mate[],
  currentId: string | null,
  direction: 1 | -1,
): Mate | null {
  const { main, pinned, others } = orderedMates(mates);
  const order = [...(main ? [main] : []), ...pinned, ...others];
  if (order.length === 0) return null;
  const index = order.findIndex((mate) =>
    currentId === null ? mate === main : mate.id === currentId,
  );
  if (index === -1) return order[0] ?? null;
  return order[(index + direction + order.length) % order.length] ?? null;
}
