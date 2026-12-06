// FILE: syntaxHighlighting.ts
// Purpose: Shared syntax-highlighting cache and Shiki helpers for read-only code surfaces.
// Layer: Web UI utility
// Depends on: @pierre/diffs shared highlighter and diff theme utilities.

import type { DiffsHighlighter, SupportedLanguages } from "@pierre/diffs";

import { basenameOfPath } from "../file-icons";
import { resolveLanguageFromFileName } from "./fileLanguageMap";
import { fnv1a32, resolveDiffThemeName, type DiffThemeName } from "./diffTheme";
import { LRUCache } from "./lruCache";

const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;

export { MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS } from "./syntaxHighlightingLimits";

const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);
const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

export function getSyntaxLanguageForPath(pathValue: string): string {
  return resolveLanguageFromFileName(basenameOfPath(pathValue));
}

export function createSyntaxHighlightCacheKey(
  code: string,
  language: string,
  themeName: DiffThemeName,
): string {
  return `${fnv1a32(code).toString(36)}:${code.length}:${language}:${themeName}`;
}

function estimateHighlightedSize(html: string, code: string): number {
  return Math.max(html.length * 2, code.length * 3);
}

export function getCachedSyntaxHighlightedHtml(cacheKey: string): string | null {
  return highlightedCodeCache.get(cacheKey);
}

export function cacheSyntaxHighlightedHtml(
  cacheKey: string,
  highlightedHtml: string,
  code: string,
) {
  highlightedCodeCache.set(
    cacheKey,
    highlightedHtml,
    estimateHighlightedSize(highlightedHtml, code),
  );
}

export function getSyntaxHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = import("@pierre/diffs")
    .then(({ getSharedHighlighter }) =>
      getSharedHighlighter({
        themes: [resolveDiffThemeName("dark"), resolveDiffThemeName("light")],
        langs: [language as SupportedLanguages],
        preferredHighlighter: "shiki-js",
      }),
    )
    .catch((err) => {
      highlighterPromiseCache.delete(language);
      if (language === "text") {
        throw err;
      }
      return getSyntaxHighlighterPromise("text");
    });
  highlighterPromiseCache.set(language, promise);
  return promise;
}

export function highlightCodeToHtmlWithFallback(
  highlighter: DiffsHighlighter,
  code: string,
  language: string,
  themeName: DiffThemeName,
): string {
  try {
    return highlighter.codeToHtml(code, { lang: language, theme: themeName });
  } catch (error) {
    console.warn(
      `Code highlighting failed for language "${language}", falling back to plain text.`,
      error instanceof Error ? error.message : error,
    );
    return highlighter.codeToHtml(code, { lang: "text", theme: themeName });
  }
}

interface PendingHighlightJob {
  readonly cacheKey: string;
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
  readonly cacheResult: boolean;
  readonly onHighlighted: (html: string) => void;
  cancelled: boolean;
}

const HIGHLIGHT_FRAME_BUDGET_MS = 6;
const resolvedHighlighters = new Map<string, DiffsHighlighter>();
const highlightQueue: PendingHighlightJob[] = [];
let highlightDrainHandle: number | null = null;
let highlightDrainUsesRaf = false;

interface NavigatorSchedulingLike {
  readonly isInputPending?: () => boolean;
}

function hasPendingUserInput(): boolean {
  if (typeof navigator === "undefined") return false;
  const scheduling = (navigator as Navigator & { readonly scheduling?: NavigatorSchedulingLike })
    .scheduling;
  return scheduling?.isInputPending?.() === true;
}

function scheduleNextHighlightSlice(): void {
  if (highlightDrainHandle !== null || highlightQueue.length === 0) return;
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    highlightDrainUsesRaf = true;
    highlightDrainHandle = window.requestAnimationFrame(() => {
      highlightDrainHandle = null;
      drainHighlightQueue();
    });
    return;
  }
  highlightDrainUsesRaf = false;
  highlightDrainHandle = setTimeout(() => {
    highlightDrainHandle = null;
    drainHighlightQueue();
  }, 0) as unknown as number;
}

function drainHighlightQueue(): void {
  const sliceStart = performance.now();
  let processed = 0;

  while (highlightQueue.length > 0) {
    if (processed > 0 && performance.now() - sliceStart >= HIGHLIGHT_FRAME_BUDGET_MS) {
      break;
    }
    if (hasPendingUserInput()) {
      break;
    }
    const job = highlightQueue.shift()!;
    if (job.cancelled) continue;

    const cached = getCachedSyntaxHighlightedHtml(job.cacheKey);
    if (cached !== null) {
      job.onHighlighted(cached);
      continue;
    }

    const highlighter = resolvedHighlighters.get(job.language);
    if (!highlighter) {
      // Highlighter not loaded yet: load asynchronously and re-enqueue once ready.
      void getSyntaxHighlighterPromise(job.language)
        .then((loaded) => {
          resolvedHighlighters.set(job.language, loaded);
          if (!job.cancelled) {
            highlightQueue.push(job);
            scheduleNextHighlightSlice();
          }
        })
        .catch(() => undefined);
      continue;
    }

    const html = highlightCodeToHtmlWithFallback(
      highlighter,
      job.code,
      job.language,
      job.themeName,
    );
    if (job.cacheResult) {
      cacheSyntaxHighlightedHtml(job.cacheKey, html, job.code);
    }
    processed += 1;
    if (!job.cancelled) {
      job.onHighlighted(html);
    }
  }

  if (highlightQueue.length > 0) {
    scheduleNextHighlightSlice();
  }
}

/**
 * Schedule Shiki tokenization outside React render on a frame-budgeted queue
 * that yields immediately when user input is pending, preventing syntax
 * highlighting from locking typing or scrolling.
 */
export function scheduleSyntaxHighlight(input: {
  readonly cacheKey: string;
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
  readonly cacheResult: boolean;
  readonly onHighlighted: (html: string) => void;
}): () => void {
  const job: PendingHighlightJob = {
    ...input,
    cancelled: false,
  };
  highlightQueue.push(job);
  scheduleNextHighlightSlice();
  return () => {
    job.cancelled = true;
  };
}

export function resetSyntaxHighlightingSchedulerForTest(): void {
  if (highlightDrainHandle !== null) {
    if (
      highlightDrainUsesRaf &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(highlightDrainHandle);
    } else {
      clearTimeout(highlightDrainHandle);
    }
    highlightDrainHandle = null;
  }
  highlightQueue.length = 0;
  resolvedHighlighters.clear();
  highlighterPromiseCache.clear();
  highlightedCodeCache.clear();
}
