import type { DeviceOpenPaneRequestedEvent } from "@synara/contracts";
import { useEffect, useEffectEvent } from "react";

import { ensureNativeApi } from "~/nativeApi";
import { useDeviceStateStore } from "../deviceStateStore";

/** Mounted once by EventRouter, including while settings or split view is open. */
export function useDeviceEventBridge(): void {
  useEffect(() => {
    const unsubscribe = ensureNativeApi().device.onEvent((event) => {
      const store = useDeviceStateStore.getState();
      if (event.type === "device.thread-state") {
        store.upsertThreadState(event.state);
      } else {
        // The server sends this once per thread/device. Retain it until a
        // surface can honor it, even if automatic opening is currently off.
        store.queueOpenRequest(event);
      }
    });
    return unsubscribe;
  }, []);
}

export function useDevicePaneOpenRequests(input: {
  /** Null while automatic opening is disabled or the surface cannot host a device pane. */
  readonly onOpenPaneRequested: ((event: DeviceOpenPaneRequestedEvent) => void) | null;
}): void {
  const pendingOpenRequests = useDeviceStateStore((store) => store.pendingOpenRequests);
  const openEnabled = input.onOpenPaneRequested !== null;
  const deliverPendingRequests = useEffectEvent(() => {
    const onOpen = input.onOpenPaneRequested;
    if (!onOpen) return;
    // Consume before delivery so remounting or closing a pane never replays it.
    for (const event of useDeviceStateStore.getState().takeOpenRequests()) onOpen(event);
  });

  useEffect(() => {
    if (openEnabled) deliverPendingRequests();
  }, [openEnabled, pendingOpenRequests]);
}
