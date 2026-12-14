// FILE: HtmlFilePreview.tsx
// Purpose: Sandboxed rendered preview for standalone workspace HTML files inside
//          WorkspaceFilePreview, reusing Synara's opaque-origin srcdoc + CSP model.
// Layer: Web file-preview UI
// Exports: HtmlFilePreview

import {
  buildHtmlFilePreviewDocument,
  readInlineVisualFrameMessage,
} from "@synara/shared/inlineVisual";
import {
  type RefObject,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { useTranslation } from "~/i18n";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { PanelStateMessage } from "./chat/PanelStateMessage";
import { Button } from "./ui/button";

export interface HtmlFilePreviewProps {
  readonly html: string;
  readonly title: string;
  readonly truncated: boolean;
  /** Incremented by the parent header Reload action to remount the iframe. */
  readonly reloadNonce: number;
  readonly desktopPresentation?: boolean;
  readonly frameRef?: RefObject<HTMLIFrameElement | null> | undefined;
}

export function HtmlFilePreview(props: HtmlFilePreviewProps) {
  const { t } = useTranslation();
  const desktopPresentation = props.desktopPresentation ?? isDesktopPresentation;

  // Browsers cannot intercept a document navigating its own iframe before the
  // network request. Desktop workspace frames share the controller's native
  // subframe navigation guard (attachAppSubframeNavigationGuard).
  if (!desktopPresentation) {
    return (
      <PanelStateMessage density="compact" fill="flex">
        <p className="text-ui-sm text-muted-foreground">
          {t("workspace:htmlFilePreview_desktopOnly")}
        </p>
      </PanelStateMessage>
    );
  }

  if (props.truncated) {
    return (
      <PanelStateMessage density="compact" fill="flex">
        <p className="text-ui-sm text-muted-foreground">
          {t("workspace:htmlFilePreview_truncated")}
        </p>
      </PanelStateMessage>
    );
  }

  return (
    <SandboxedHtmlFileFrame
      key={`${props.reloadNonce}\0${props.html}`}
      frameRef={props.frameRef}
      html={props.html}
      title={props.title}
    />
  );
}

function SandboxedHtmlFileFrame(props: Pick<HtmlFilePreviewProps, "html" | "title" | "frameRef">) {
  const { t } = useTranslation();
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);

  const reload = () => {
    setStopped(false);
    setGeneration((current) => current + 1);
  };

  if (stopped) {
    return (
      <PanelStateMessage density="compact" fill="flex">
        <div className="flex flex-col items-center gap-2">
          <p className="text-ui-sm text-muted-foreground">
            {t("workspace:htmlFilePreview_stopped")}
          </p>
          <Button size="xs" variant="outline" onClick={reload}>
            {t("computer:panel_reload")}
          </Button>
        </div>
      </PanelStateMessage>
    );
  }

  return (
    <SandboxedHtmlFileDocument
      key={generation}
      frameRef={props.frameRef}
      html={props.html}
      title={props.title}
      onStopped={() => setStopped(true)}
    />
  );
}

function SandboxedHtmlFileDocument(props: {
  readonly html: string;
  readonly title: string;
  readonly onStopped: () => void;
  readonly frameRef?: RefObject<HTMLIFrameElement | null> | undefined;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  useImperativeHandle(props.frameRef, () => frameRef.current!, []);
  const srcDoc = useMemo(() => buildHtmlFilePreviewDocument(props.html), [props.html]);
  const onStoppedRef = useRef(props.onStopped);
  const loads = useRef(0);
  const loadedWindow = useRef<Window | null>(null);

  useLayoutEffect(() => {
    onStoppedRef.current = props.onStopped;
  });

  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (frame === null || event.source === null || event.source !== frame.contentWindow) {
        return;
      }
      const message = readInlineVisualFrameMessage(event.data);
      if (message?.type === "stopped") {
        onStoppedRef.current();
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, []);

  const handleLoad = () => {
    // A second load on the same frame window means the document navigated away
    // from its initial srcdoc; stop showing it.
    const frameWindow = frameRef.current?.contentWindow ?? null;
    if (frameWindow !== loadedWindow.current) {
      loadedWindow.current = frameWindow;
      loads.current = 0;
    }
    loads.current += 1;
    if (loads.current > 1) {
      onStoppedRef.current();
    }
  };

  return (
    <iframe
      ref={frameRef}
      srcDoc={srcDoc}
      title={props.title}
      // Never allow-same-origin: the opaque origin keeps the file isolated from
      // the app's storage, cookies, and DOM. No popups, modals, downloads, or
      // top navigation; forms only so submit handlers run (CSP blocks action).
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      onLoad={handleLoad}
      className="block h-full min-h-0 w-full flex-1 border-0 bg-white"
      data-html-file-preview-frame=""
    />
  );
}
