import { cn } from "~/lib/utils";
import { useCanvasEditorStore } from "../canvasStores";
import { CanvasInspector } from "../inspector/CanvasInspector";
import { CanvasViewport } from "./CanvasViewport";

export function CanvasEditorSurface({
  inspector,
  zoomInHeader = false,
  className,
}: {
  inspector: boolean | "slim";
  zoomInHeader?: boolean;
  className?: string;
}) {
  const uiHidden = useCanvasEditorStore((state) => state.uiHidden);
  const showInspector = inspector !== false && !uiHidden;
  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 text-foreground", className)}>
      <div className="relative min-h-0 min-w-0 flex-1">
        <CanvasViewport zoomOutside={zoomInHeader} toolbar />
      </div>
      {showInspector && (
        <aside
          className={cn(
            "flex shrink-0 flex-col border-s border-border",
            inspector === "slim" ? "w-58" : "w-70",
          )}
        >
          <CanvasInspector className="min-h-0 flex-1" selectionRow={inspector === "slim"} />
        </aside>
      )}
    </div>
  );
}
