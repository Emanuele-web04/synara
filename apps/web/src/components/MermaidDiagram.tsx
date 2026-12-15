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
const MAX_DIAGRAM_EDGES = 500;

type MermaidTheme = "light" | "dark";

interface DiagramImage {
  code: string;
  theme: MermaidTheme;
  url: string;
  widthEm: number;
  title: string;
}

// Flowchart nodes can point at an image. Mermaid loads and decodes that image while
// laying out the diagram, before any SVG exists, so a stalled URL would hold this
// queue open for every later diagram. Those diagrams keep their source instead.
function hasImageBackedNode(type: string, db: unknown): boolean {
  if (type !== "flowchart-v2" && type !== "flowchart-elk") {
    return false;
  }
  if (typeof db !== "object" || db === null) {
    return false;
  }
  const flowchartDb = db as { getVertices?: () => Map<string, { img?: string }> };
  if (typeof flowchartDb.getVertices !== "function") {
    return false;
  }
  return Array.from(flowchartDb.getVertices().values()).some((vertex) => Boolean(vertex.img));
}

export default function MermaidDiagram({
  code,
  theme,
  fallback,
}: {
  code: string;
  theme: MermaidTheme;
  fallback: ReactNode;
}) {
  const { t } = useTranslation();
  const fallbackTitle = t("chat:mermaidDiagram");
  const hostRef = useRef<HTMLDivElement>(null);
  const fallbackTitleRef = useRef(fallbackTitle);
  fallbackTitleRef.current = fallbackTitle;
  const [image, setImage] = useState<DiagramImage | null>(null);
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
    if (!visible || !code.trim() || code.length > MAX_MERMAID_DIAGRAM_LENGTH) {
      return;
    }
    let cancelled = false;
    let objectUrl: string | undefined;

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
        maxEdges: MAX_DIAGRAM_EDGES,
        suppressErrorRendering: true,
        // Diagram directives and frontmatter cannot override application-owned
        // settings: themes, layout, sanitizer options or resource limits. The root
        // htmlLabels key is not part of defaultConfig, so it is named explicitly.
        secure: [...Object.keys(mermaid.mermaidAPI.defaultConfig), "htmlLabels"],
      });
      const parsed = await mermaid.mermaidAPI.getDiagramFromText(code);
      if (cancelled || hasImageBackedNode(parsed.type, parsed.db)) {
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
        const width = Number(root.getAttribute("viewBox")?.trim().split(/\s+/)[2]);
        if (root.localName !== "svg" || !Number.isFinite(width) || width <= 0) {
          return;
        }
        objectUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setImage({
          code,
          theme,
          url: objectUrl,
          widthEm: width / fontSize,
          title: root.querySelector("title")?.textContent?.trim() || fallbackTitleRef.current,
        });
      } finally {
        container.remove();
      }
    };

    // A parse or render failure keeps the copyable source and must not poison the queue.
    renderQueue = renderQueue.then(renderDiagram).catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [code, theme, visible]);

  const currentImage = image?.code === code && image.theme === theme ? image : null;
  return (
    <div ref={hostRef}>
      {currentImage ? (
        <div className="flex justify-center p-3">
          {/* An SVG image is passive: no injected DOM, click handlers or scripts. */}
          <img
            src={currentImage.url}
            alt={currentImage.title}
            className="block h-auto max-w-full"
            style={{ width: `${currentImage.widthEm}em` }}
            onError={() => setImage(null)}
          />
        </div>
      ) : (
        fallback
      )}
    </div>
  );
}
