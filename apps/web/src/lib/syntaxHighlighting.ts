// FILE: syntaxHighlighting.ts
// Purpose: Shared syntax-highlighting cache and Shiki helpers for read-only code surfaces.
// Layer: Web UI utility
// Depends on: @pierre/diffs shared highlighter and diff theme utilities.

import type { SyntaxHighlightRequest } from "./syntaxHighlight.worker";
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

interface HighlightJob {
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
  readonly cacheKey: string;
  readonly cacheResult: boolean;
  readonly onHighlighted: (html: string) => void;
}

const queue = new Set<HighlightJob>();
let worker: Worker | undefined;
let active: HighlightJob | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

const sentLanguages = new Set<string>();
const sentThemes = new Set<DiffThemeName>();

function releaseWorker() {
  sentLanguages.clear();
  sentThemes.clear();
  worker?.terminate();
  worker = undefined;
  clearTimeout(idleTimer);
}

async function drainQueue() {
  if (active) return;
  const job = queue.values().next().value;
  if (!job) {
    if (worker) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(releaseWorker, 15_000);
    }
    return;
  }
  clearTimeout(idleTimer);
  active = job;
  // Only dispatch the next block when the worker is free. If a streamed
  // block changes while queued, its previous version never gets tokenized.
  const finish = (html: string | null) => {
    const deliver = queue.delete(job);
    active = undefined;
    try {
      if (deliver && html !== null) {
        if (job.cacheResult) cacheSyntaxHighlightedHtml(job.cacheKey, html, job.code);
        job.onHighlighted(html);
      }
    } finally {
      queueMicrotask(drainQueue);
    }
  };
  const cached = getCachedSyntaxHighlightedHtml(job.cacheKey);
  if (cached !== null) {
    finish(cached);
    return;
  }
  const fail = () => {
    releaseWorker();
    finish(null);
  };
  try {
    const { resolveLanguages, resolveThemes } = await import("@pierre/diffs");
    const [languages, themes] = await Promise.all([
      sentLanguages.has(job.language)
        ? []
        : resolveLanguages([job.language as SupportedLanguages]).catch(() => []),
      sentThemes.has(job.themeName) ? [] : resolveThemes([job.themeName]),
    ]);
    if (!queue.has(job)) {
      finish(null);
      return;
    }
    worker ??= new Worker(new URL("./syntaxHighlight.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<string | null>) => finish(event.data);
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage({
      languages: languages.flatMap((entry) => entry.data),
      themes,
      code: job.code,
      language: job.language,
      themeName: job.themeName,
    } satisfies SyntaxHighlightRequest);
    sentLanguages.add(job.language);
    sentThemes.add(job.themeName);
  } catch {
    fail();
  }
}

export function scheduleSyntaxHighlight(job: HighlightJob): () => void {
  queue.add(job);
  queueMicrotask(drainQueue);
  return () => {
    queue.delete(job);
  };
}
