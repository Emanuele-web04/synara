import type { CanvasFramePreview as Preview } from "@synara/contracts";
import { memo, useLayoutEffect, useRef } from "react";
import { renderDesignFrame, type DesignRenderContext } from "~/lib/designCanvas";

const PREVIEW_CONTEXT: DesignRenderContext = {
  assetUrl: () => null,
  fonts: new Map<string, string>(),
};

export const CanvasFramePreview = memo(function CanvasFramePreview({
  frame,
  context = PREVIEW_CONTEXT,
}: {
  frame: Preview;
  context?: DesignRenderContext;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    renderDesignFrame(shadow, frame, context);
  }, [context, frame]);
  return <div ref={host} inert style={{ width: frame.width, height: frame.height }} />;
});
