import { useEffect, useState } from "react";

import { fetchExecutionResourceUrl } from "../wsHttpUrl";
import { loadPdfDocument, type PDFDocumentProxy } from "./pdfEngine";
import type { PdfPageIntrinsicSize } from "./pdfZoom";

export type PdfDocumentStatus = "loading" | "ready" | "error";

export interface PdfDocumentState {
  status: PdfDocumentStatus;
  document: PDFDocumentProxy | null;
  numPages: number;
  firstPageSize: PdfPageIntrinsicSize | null;
  error: string | null;
}

const INITIAL_STATE: PdfDocumentState = {
  status: "loading",
  document: null,
  numPages: 0,
  firstPageSize: null,
  error: null,
};

interface PdfLoadSession {
  cancelled: boolean;
  loadedDocument: PDFDocumentProxy | null;
}

interface PdfLoadState {
  url: string;
  generation: number;
  state: PdfDocumentState;
}

export function usePdfDocument(url: string): PdfDocumentState {
  // A generation separates visits to one URL, else A -> B -> A can revive A's proxy that B's cleanup destroyed.
  const [storedLoad, setStoredLoad] = useState<PdfLoadState>(() => ({
    url,
    generation: 0,
    state: INITIAL_STATE,
  }));
  const load =
    storedLoad.url === url
      ? storedLoad
      : { url, generation: storedLoad.generation + 1, state: INITIAL_STATE };
  if (load !== storedLoad) {
    setStoredLoad(load);
  }

  useEffect(() => {
    const session: PdfLoadSession = { cancelled: false, loadedDocument: null };
    const abortController = new AbortController();
    const generation = load.generation;

    void loadPdfIntoState(url, session, abortController, (next) => {
      setStoredLoad((current) =>
        current.url === url && current.generation === generation
          ? { ...current, state: next }
          : current,
      );
    });

    return () => {
      session.cancelled = true;
      abortController.abort();
      destroySessionDocument(session);
    };
  }, [load.generation, url]);

  return load.state;
}

function destroySessionDocument(session: PdfLoadSession): void {
  const document = session.loadedDocument;
  session.loadedDocument = null;
  if (document) {
    void document.destroy();
  }
}

// Module-level so try/catch stays outside the compiled hook; React Compiler does not support try/catch and would skip the hook.
async function loadPdfIntoState(
  url: string,
  session: PdfLoadSession,
  abortController: AbortController,
  setState: (state: PdfDocumentState) => void,
): Promise<void> {
  try {
    const response = await fetchExecutionResourceUrl(url, { signal: abortController.signal });
    if (!response.ok) {
      throw new Error(`Failed to load PDF (${response.status})`);
    }
    const bytes = await response.arrayBuffer();
    if (session.cancelled) {
      return;
    }
    const document = await loadPdfDocument(bytes);
    session.loadedDocument = document;
    if (session.cancelled) {
      destroySessionDocument(session);
      return;
    }
    const firstPage = await document.getPage(1);
    const viewport = firstPage.getViewport({ scale: 1 });
    if (session.cancelled) {
      destroySessionDocument(session);
      return;
    }
    setState({
      status: "ready",
      document,
      numPages: document.numPages,
      firstPageSize: { width: viewport.width, height: viewport.height },
      error: null,
    });
  } catch (error) {
    if (session.cancelled || abortController.signal.aborted) {
      return;
    }
    destroySessionDocument(session);
    setState({
      status: "error",
      document: null,
      numPages: 0,
      firstPageSize: null,
      error: error instanceof Error ? error.message : "Could not open this PDF.",
    });
  }
}
