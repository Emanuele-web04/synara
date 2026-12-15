import { useLayoutEffect, useRef, useState, type RefObject } from "react";

const EDITOR_SELECTOR = '[data-testid="composer-editor"]';
const PREDICTION_LINE_SELECTOR = '[data-testid="composer-prediction"] [data-prediction-line]';
const SURFACE_SELECTOR = "[data-chat-composer-surface]";
const UNMEASURED_ROW_CHROME_SHARE = 0.5;
/** A line must clear the slot by this much, or a line at the edge flips row/block on every render. */
const SLOT_FIT_MARGIN_PX = 2;

const cachedLineHeightByElement = new WeakMap<HTMLElement, number>();

function measureLineWidth(line: Element, lineHeightSource: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(line);
  const rect = range.getBoundingClientRect();
  let lineHeight = cachedLineHeightByElement.get(lineHeightSource);
  if (lineHeight === undefined) {
    const parsed = Number.parseFloat(getComputedStyle(lineHeightSource).lineHeight);
    lineHeight = Number.isFinite(parsed) ? parsed : Number.NaN;
    cachedLineHeightByElement.set(lineHeightSource, lineHeight);
  }
  if (Number.isFinite(lineHeight) && rect.height > lineHeight * 1.5) {
    return Number.POSITIVE_INFINITY;
  }
  return rect.width;
}

function measureDraftLineWidth(editor: HTMLElement): number {
  if (editor.children.length > 1) return Number.POSITIVE_INFINITY;
  const line = editor.children[0];
  if (!line) return 0;
  return measureLineWidth(line, editor);
}

export function useComposerSingleRow(input: {
  formRef: RefObject<HTMLFormElement | null>;
  eligible: boolean;
  prompt: string;
  prediction?: string | null | undefined;
}): boolean {
  const { formRef, eligible, prompt, prediction = null } = input;
  const [fits, setFits] = useState(true);
  const singleRow = eligible && fits;
  const rowChromeWidthRef = useRef<number | null>(null);
  const promptRef = useRef(prompt);
  const predictionRef = useRef(prediction);
  const singleRowRef = useRef(singleRow);
  useLayoutEffect(() => {
    promptRef.current = prompt;
    predictionRef.current = prediction;
    singleRowRef.current = singleRow;
  });
  const rowRejectedInputRef = useRef<{
    readonly prompt: string;
    readonly prediction: string | null;
    readonly surfaceWidth: number;
  } | null>(null);
  const attachmentRef = useRef<{
    readonly form: HTMLFormElement;
    readonly editor: HTMLElement;
    readonly surface: HTMLElement;
    readonly observer: ResizeObserver | null;
    readonly sync: () => void;
  } | null>(null);

  useLayoutEffect(() => {
    const attached = attachmentRef.current;
    const form = eligible ? formRef.current : null;
    if (
      attached !== null &&
      attached.form === form &&
      attached.editor.isConnected &&
      attached.surface.isConnected
    ) {
      return;
    }
    attached?.observer?.disconnect();
    attachmentRef.current = null;
    const editor = form?.querySelector<HTMLElement>(EDITOR_SELECTOR);
    const surface = editor?.closest<HTMLElement>(SURFACE_SELECTOR);
    if (!form || !editor || !surface) return;
    const sync = () => {
      const currentPrompt = promptRef.current;
      const currentPrediction = predictionRef.current;
      if (currentPrompt.includes("\n")) {
        setFits(false);
        return;
      }
      // Fractional widths: a rounded clientWidth leaves a sub-pixel band where the row wraps while the block measures the line as fitting.
      const surfaceWidth = surface.getBoundingClientRect().width;
      const editorWidth = editor.getBoundingClientRect().width;
      if (surfaceWidth <= 0 || editorWidth <= 0) return;
      if (singleRowRef.current) {
        rowChromeWidthRef.current = surfaceWidth - editorWidth;
      }
      if (currentPrompt.length === 0 && !currentPrediction) {
        setFits(true);
        return;
      }
      const rowChromeWidth =
        rowChromeWidthRef.current ?? surfaceWidth * UNMEASURED_ROW_CHROME_SHARE;
      const slotWidth = surfaceWidth - rowChromeWidth;
      const ghost = currentPrediction
        ? surface.querySelector<HTMLElement>(PREDICTION_LINE_SELECTOR)
        : null;
      const lineWidth = ghost ? measureLineWidth(ghost, ghost) : measureDraftLineWidth(editor);
      const lineFits = lineWidth <= slotWidth - SLOT_FIT_MARGIN_PX;
      if (singleRowRef.current) {
        rowRejectedInputRef.current = lineFits
          ? null
          : { prompt: currentPrompt, prediction: currentPrediction, surfaceWidth };
      } else {
        const rejected = rowRejectedInputRef.current;
        if (
          rejected !== null &&
          rejected.prompt === currentPrompt &&
          rejected.prediction === currentPrediction &&
          surfaceWidth <= rejected.surfaceWidth
        ) {
          setFits(false);
          return;
        }
      }
      setFits(lineFits);
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            cachedLineHeightByElement.delete(editor);
            const ghost = predictionRef.current
              ? surface.querySelector<HTMLElement>(PREDICTION_LINE_SELECTOR)
              : null;
            if (ghost) cachedLineHeightByElement.delete(ghost);
            sync();
          });
    observer?.observe(editor);
    observer?.observe(surface);
    attachmentRef.current = { form, editor, surface, observer, sync };
    sync();
  });

  useLayoutEffect(() => {
    if (!eligible) return;
    attachmentRef.current?.sync();
  }, [eligible, prediction, prompt, singleRow]);

  useLayoutEffect(
    () => () => {
      attachmentRef.current?.observer?.disconnect();
      attachmentRef.current = null;
    },
    [],
  );

  return singleRow;
}
