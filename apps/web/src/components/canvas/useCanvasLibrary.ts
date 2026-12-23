import {
  WS_CANVAS_LIBRARY_CAPABILITY,
  WS_CANVAS_LIBRARY_ITEMS_CAPABILITY,
  type CanvasStreamEvent,
} from "@synara/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { answerCanvasRenderRequest } from "~/lib/canvasExport";
import { ensureNativeApi } from "~/nativeApi";
import { onWsServerCapabilitiesChange, readWsServerCapabilities } from "~/wsNativeApi";
import { addWsTransportStateListener, readLatestWsTransportState } from "~/wsTransportEvents";
import { loadCanvasAssets } from "./canvasAssets";
import { useCanvasActivityStore, useCanvasPaneRequestStore } from "./canvasStores";
import { handleCanvasChanged } from "./canvasWorkCache";
import { useDesignCanvasAccess } from "./designCanvasAccess";

async function answerRender(event: Extract<CanvasStreamEvent, { type: "render" }>) {
  const api = ensureNativeApi();
  try {
    const work = await api.canvas.get({ workId: event.workId });
    const page = work.pages.find((item) => item.id === event.pageId);
    if (!page) throw new Error("page not found");
    const assets = await loadCanvasAssets(work.id, work.assets);
    const result = await answerCanvasRenderRequest(event, page, assets);
    await api.canvas.submitRender({ requestId: event.requestId, result });
  } catch (cause) {
    await api.canvas
      .submitRender({
        requestId: event.requestId,
        result: { error: (cause instanceof Error ? cause.message : "render failed").slice(0, 500) },
      })
      .catch(() => {});
  }
}

export function useCanvasLibrary() {
  const access = useDesignCanvasAccess();
  const [capabilities, setCapabilities] = useState(readWsServerCapabilities);
  const [transport, setTransport] = useState(readLatestWsTransportState);
  useEffect(() => onWsServerCapabilitiesChange(setCapabilities, { replayCurrent: true }), []);
  useEffect(() => addWsTransportStateListener(setTransport, { replayCurrent: true }), []);
  const supported =
    access === "granted" && capabilities?.includes(WS_CANVAS_LIBRARY_CAPABILITY) === true;
  return {
    supported,
    itemsSupported: capabilities?.includes(WS_CANVAS_LIBRARY_ITEMS_CAPABILITY) === true,
    capabilitiesKnown: capabilities !== null,
    negotiating: access === "pending" || (access === "granted" && capabilities === null),
    locked: access === "locked",
    disconnected: transport !== null && transport !== "open",
  };
}

export function CanvasEventBridge() {
  const client = useQueryClient();
  const { supported, locked } = useCanvasLibrary();
  useEffect(() => {
    if (locked) useCanvasPaneRequestStore.getState().take();
    if (!supported) return;
    return ensureNativeApi().canvas.onEvent((event) => {
      if (event.type === "activity") {
        useCanvasActivityStore.getState().record(event);
        useCanvasPaneRequestStore.getState().noteActivity(event);
      } else if (event.type === "render") void answerRender(event);
      else handleCanvasChanged(client, event);
    });
  }, [client, locked, supported]);
  return null;
}
