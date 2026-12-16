// FILE: MermaidDiagram.tsx
// Purpose: Render a settled Mermaid fence as a passive SVG image.
// Layer: Web markdown presentation component
// Exports: default MermaidDiagram

// Mermaid stays in this lazy chunk; ordinary markdown never loads its renderers.
import mermaid from "mermaid";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { MAX_MERMAID_DIAGRAM_LENGTH } from "../lib/syntaxHighlightingLimits";

// Mermaid keeps its configuration in module state, so initialization and rendering
// run through one queue; two diagrams with different themes must not exchange them.
let renderQueue: Promise<void> = Promise.resolve();
let nextDiagramId = 0;

type MermaidTheme = "light" | "dark";
type DiagramStatus = "pending" | "rendered" | "failed";

interface DiagramImage {
  code: string;
  theme: MermaidTheme;
  url: string;
  widthEm: number;
  aspectRatio: number;
  title: string;
}

interface DiagramState {
  code: string;
  theme: MermaidTheme;
  status: DiagramStatus;
  image?: DiagramImage;
}

// Mermaid loads images during layout, before we turn the SVG into a passive image.
// Keep diagrams with image URLs as source. Embedded sequence icons reference
// symbols inside the diagram instead of loading an image.
function hasImageSource(type: string, db: unknown): boolean {
  if (typeof db !== "object" || db === null) {
    return false;
  }
  if (type === "sequence") {
    const sequenceDb = db as {
      getActors?: () => ReadonlyMap<string, { properties?: { icon?: unknown } }>;
    };
    return (
      typeof sequenceDb.getActors === "function" &&
      Array.from(sequenceDb.getActors().values()).some(({ properties }) => {
        const icon = properties?.icon;
        return typeof icon === "string" && icon.length > 0 && !icon.trimStart().startsWith("@");
      })
    );
  }
  if (type === "flowchart-v2" || type === "flowchart-elk") {
    const flowchartDb = db as { getVertices?: () => ReadonlyMap<string, { img?: string }> };
    return (
      typeof flowchartDb.getVertices === "function" &&
      Array.from(flowchartDb.getVertices().values()).some((vertex) => Boolean(vertex.img))
    );
  }
  return false;
}

export default function MermaidDiagram({
  code,
  theme,
  fallback,
  pending,
}: {
  code: string;
  theme: MermaidTheme;
  fallback: ReactNode;
  pending: ReactNode;
}) {
  const { t } = useTranslation();
  const fallbackTitle = t("chat:mermaidDiagram");
  const hostRef = useRef<HTMLDivElement>(null);
  const fallbackTitleRef = useRef(fallbackTitle);
  fallbackTitleRef.current = fallbackTitle;
  const [state, setState] = useState<DiagramState>(() => ({ code, theme, status: "pending" }));
  const [visible, setVisible] = useState(false);

  // Mermaid layout is main-thread work. Wait until the card is near the viewport
  // so a collapsed card or a long transcript does not render off-screen diagrams.
  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setState((current) =>
      current.code === code && current.theme === theme
        ? current
        : { code, theme, status: "pending" },
    );
    if (!code.trim() || code.length > MAX_MERMAID_DIAGRAM_LENGTH) {
      setState({ code, theme, status: "failed" });
      return;
    }
    if (!visible) {
      return;
    }
    let cancelled = false;
    let objectUrl: string | undefined;
    const fail = () => {
      if (!cancelled) {
        setState({ code, theme, status: "failed" });
      }
    };

    const renderDiagram = async () => {
      const host = hostRef.current;
      if (cancelled || !host) {
        return;
      }
      const style = getComputedStyle(host);
      const fontSize = Number.parseFloat(style.fontSize) || 16;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: theme === "dark" ? "dark" : "default",
        fontFamily: style.fontFamily,
        fontSize,
        htmlLabels: false,
        layout: "elk",
        flowchart: { htmlLabels: false },
        maxTextSize: MAX_MERMAID_DIAGRAM_LENGTH,
        maxEdges: 500,
        suppressErrorRendering: true,
        // Diagram directives and frontmatter cannot override application-owned
        // settings: themes, layout, sanitizer options or resource limits. The root
        // htmlLabels key is not part of defaultConfig, so it is named explicitly.
        secure: [...Object.keys(mermaid.mermaidAPI.defaultConfig), "htmlLabels"],
      });
      const parsed = await mermaid.mermaidAPI.getDiagramFromText(code);
      if (cancelled) {
        return;
      }
      if (hasImageSource(parsed.type, parsed.db)) {
        fail();
        return;
      }
      const container = document.createElement("div");
      container.setAttribute("aria-hidden", "true");
      Object.assign(container.style, {
        position: "fixed",
        left: "-100000px",
        top: "0",
        visibility: "hidden",
        pointerEvents: "none",
      });
      document.body.append(container);
      try {
        const { svg } = await mermaid.render(`synara-mermaid-${++nextDiagramId}`, code, container);
        if (cancelled) {
          return;
        }
        const svgDocument = new DOMParser().parseFromString(svg, "image/svg+xml");
        const root = svgDocument.documentElement;
        const viewBox = root.getAttribute("viewBox")?.trim().split(/\s+/).map(Number) ?? [];
        const viewBoxWidth = viewBox[2];
        const viewBoxHeight = viewBox[3];
        if (
          root.localName !== "svg" ||
          viewBoxWidth === undefined ||
          viewBoxHeight === undefined ||
          !Number.isFinite(viewBoxWidth) ||
          viewBoxWidth <= 0 ||
          !Number.isFinite(viewBoxHeight) ||
          viewBoxHeight <= 0
        ) {
          fail();
          return;
        }
        objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setState({
          code,
          theme,
          status: "rendered",
          image: {
            code,
            theme,
            url: objectUrl,
            widthEm: viewBoxWidth / fontSize,
            aspectRatio: viewBoxWidth / viewBoxHeight,
            title: root.querySelector("title")?.textContent?.trim() || fallbackTitleRef.current,
          },
        });
      } finally {
        container.remove();
      }
    };

    // A parse or render failure keeps the copyable source and must not poison the queue.
    renderQueue = renderQueue.then(renderDiagram).catch(fail);
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [code, theme, visible]);

  const matches = state.code === code && state.theme === theme;
  const status = matches ? state.status : "pending";
  const currentImage = matches && state.status === "rendered" ? state.image : null;
  const handleImageError = () => setState({ code, theme, status: "failed" });

  return (
    <div ref={hostRef}>
      {currentImage ? (
        <div className="flex justify-center p-3">
          {/* An SVG image is passive: no injected DOM, click handlers or scripts. */}
          <img
            src={currentImage.url}
            alt={currentImage.title}
            className="block h-auto max-w-full"
            style={{
              width: `${currentImage.widthEm}em`,
              aspectRatio: String(currentImage.aspectRatio),
            }}
            onError={handleImageError}
          />
        </div>
      ) : status === "failed" ? (
        fallback
      ) : (
        pending
      )}
    </div>
  );
}
