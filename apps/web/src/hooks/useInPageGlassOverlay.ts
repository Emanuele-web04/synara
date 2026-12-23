import { useEffect, useRef } from "react";

import { registerInPageGlassOverlay } from "~/lib/glassOverlayCutout";

export function useInPageGlassOverlay<T extends HTMLElement>(active: boolean) {
  const wrapperRef = useRef<T>(null);
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!active || !wrapper) return;
    return registerInPageGlassOverlay(wrapper);
  }, [active]);
  return wrapperRef;
}
