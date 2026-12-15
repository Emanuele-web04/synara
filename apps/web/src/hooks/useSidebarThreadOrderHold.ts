import { useEffect, useMemo, useState } from "react";

import type { SidebarThreadSortOrder } from "../appSettings";
import {
  getSidebarThreadSortKey,
  type SidebarThreadSortInput,
  type SidebarThreadSortKey,
} from "../components/Sidebar.logic";
import { isEditableEventTarget } from "../lib/editableEventTarget";
import { useStableValue } from "./useStableValue";

export function useIsPointerWithin(element: HTMLElement | null): boolean {
  const [within, setWithin] = useState(false);

  useEffect(() => {
    if (!element) return;
    let current = false;
    const update = (next: boolean) => {
      if (next === current) return;
      current = next;
      setWithin(next);
    };
    const isInside = (target: EventTarget | null) =>
      target instanceof Node && element.contains(target);
    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      update(isInside(event.target));
    };
    const handlePointerOut = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.relatedTarget !== null) return;
      if (!isInside(document.elementFromPoint(event.clientX, event.clientY))) update(false);
    };
    const handleViewportLeave = (event: PointerEvent) => {
      if (event.pointerType !== "touch") update(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event) && !isInside(event.target)) update(false);
    };
    const handleBlur = () => update(false);
    const options = { capture: true, passive: true } as const;
    document.addEventListener("pointermove", handlePointerMove, options);
    document.addEventListener("pointerout", handlePointerOut, options);
    document.addEventListener("keydown", handleKeyDown, options);
    // Root pointerleave is an authoritative viewport exit, unlike null pointerout; no capture so a disappearing child does not count.
    const root = document.documentElement;
    root.addEventListener("pointerleave", handleViewportLeave, { passive: true });
    window.addEventListener("blur", handleBlur);
    return () => {
      document.removeEventListener("pointermove", handlePointerMove, options);
      document.removeEventListener("pointerout", handlePointerOut, options);
      document.removeEventListener("keydown", handleKeyDown, options);
      root.removeEventListener("pointerleave", handleViewportLeave);
      window.removeEventListener("blur", handleBlur);
      setWithin(false);
    };
  }, [element]);

  return element !== null && within;
}

export function useHeldSidebarThreadSortKeys(input: {
  threads: ReadonlyArray<{ id: string } & SidebarThreadSortInput>;
  sortOrder: SidebarThreadSortOrder;
  attentionFirst: boolean;
  hold: boolean;
}): ReadonlyMap<string, SidebarThreadSortKey> {
  const { threads, sortOrder, attentionFirst, hold } = input;
  const liveKeys = useMemo(
    () => ({
      sortOrder,
      attentionFirst,
      byId: new Map(
        threads.map((thread) => [
          thread.id,
          getSidebarThreadSortKey(thread, sortOrder, attentionFirst),
        ]),
      ),
    }),
    [attentionFirst, sortOrder, threads],
  );
  return useStableValue(
    liveKeys,
    (held, live) =>
      hold && held.sortOrder === live.sortOrder && held.attentionFirst === live.attentionFirst,
  ).byId;
}
