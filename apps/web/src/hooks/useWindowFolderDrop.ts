// FILE: useWindowFolderDrop.ts
// Purpose: Accept a folder dropped anywhere in the window while a modal surface is open.
//          A small drop zone is easy to miss and a stray drop outside it would otherwise
//          vanish silently, so listeners bind on `window` in the capture phase.
// Layer: Web hook
// Exports: useWindowFolderDrop

import { useEffect, useEffectEvent, useState } from "react";

import { isFileDrag, resolveDroppedFolder } from "../lib/folderDrop";

export function useWindowFolderDrop(options: {
  readonly enabled: boolean;
  readonly onFolder: (path: string) => void;
  readonly onError: (message: string) => void;
}): boolean {
  const [isDropTarget, setIsDropTarget] = useState(false);
  // Latest callbacks through effect events so the listeners bind once per `enabled` flip.
  const onFolder = useEffectEvent((path: string) => options.onFolder(path));
  const onError = useEffectEvent((message: string) => options.onError(message));

  useEffect(() => {
    if (!options.enabled) return;
    let dragDepth = 0;
    const handleDragEnter = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      dragDepth += 1;
      setIsDropTarget(true);
    };
    const handleDragOver = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const handleDragLeave = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) setIsDropTarget(false);
    };
    const handleDrop = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      dragDepth = 0;
      setIsDropTarget(false);
      const dropped = event.dataTransfer ? resolveDroppedFolder(event.dataTransfer) : null;
      if (!dropped) return;
      if ("error" in dropped) {
        onError(dropped.error);
        return;
      }
      onFolder(dropped.path);
    };
    window.addEventListener("dragenter", handleDragEnter, true);
    window.addEventListener("dragover", handleDragOver, true);
    window.addEventListener("dragleave", handleDragLeave, true);
    window.addEventListener("drop", handleDrop, true);
    return () => {
      setIsDropTarget(false);
      window.removeEventListener("dragenter", handleDragEnter, true);
      window.removeEventListener("dragover", handleDragOver, true);
      window.removeEventListener("dragleave", handleDragLeave, true);
      window.removeEventListener("drop", handleDrop, true);
    };
  }, [options.enabled]);

  return isDropTarget;
}
