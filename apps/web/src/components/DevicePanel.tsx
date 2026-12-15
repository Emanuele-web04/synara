import type {
  DeviceDescriptor,
  DeviceHardwareButton,
  DeviceUdid,
  ThreadId,
} from "@synara/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ensureNativeApi } from "~/nativeApi";
import { addWsTransportStateListener } from "~/wsTransportEvents";
import type { DockPaneRuntimeMode } from "~/lib/dockPaneActivation";
import { CheckIcon, ChevronDownIcon, LoaderCircleIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";

import { selectThreadDeviceState, useDeviceStateStore } from "../deviceStateStore";
import {
  buildDevicePickerEntries,
  canvasPointToDevicePoint,
  createDeviceRecordingState,
  deviceAttachStatusLabel,
  deviceHidUsageForKey,
  deviceKeyModifiers,
  deviceRecordingClickIntent,
  deviceSetupCheckingLabel,
  isDeviceRecordingActive,
  resolveDeviceAvailabilityView,
  resolveDisplayedDevice,
  type PendingDeviceSelection,
  resolveDeviceHardwareButtonShortcut,
  resolveDevicePointerGesture,
  resolveDevicePointSize,
  resolveDeviceSetupAction,
  shouldSubscribeToDeviceStream,
  stepDeviceRecording,
  type DevicePoint,
} from "./DevicePanel.logic";
import { DeviceScreen, deviceKindFor, RESOLUTION_SCALE } from "./device/DeviceFrame";
import {
  DEVICE_RAIL_HEIGHT_CLASS,
  DeviceControlRail,
  type DeviceRailAction,
} from "./device/DeviceControlRail";
import {
  DeviceBootingScreen,
  DeviceEmptyScreen,
  DeviceSetupScreen,
} from "./device/DeviceScreenStates";
import { useDeviceVideoStream } from "./device/useDeviceVideoStream";
import { DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { ComposerPickerMenuPopup } from "./chat/ComposerPickerMenuPopup";
import { DockPaneHeader } from "./chat/DockPaneHeader";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuTrigger } from "./ui/menu";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "./ui/alert-dialog";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
// Use the plain manager: anchored toasts are dropped unless they carry positionerProps.anchor, so notifications were silently discarded.
import { toastManager } from "./ui/toast";
import { useTranslation } from "~/i18n";
import { settleAttempt } from "~/lib/settle";

const DEVICE_SETUP_POLL_INTERVAL_MS = 5_000;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}

export default function DevicePanel(props: {
  mode: DiffPanelMode;
  threadId: ThreadId;
  runtimeMode: DockPaneRuntimeMode;
  isVisible: boolean;
  onClosePanel: () => void;
  onRequestLive?: () => void;
}) {
  const { t } = useTranslation();

  const { threadId, runtimeMode, isVisible } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const threadState = useDeviceStateStore(selectThreadDeviceState(threadId));
  const upsertThreadState = useDeviceStateStore((store) => store.upsertThreadState);
  const [busy, setBusy] = useState(false);
  const [shutdownConfirm, setShutdownConfirm] = useState(false);
  const [landscape, setLandscape] = useState(false);
  const [bootLimit, setBootLimit] = useState<{
    readonly limit: number;
    readonly candidates: readonly DeviceDescriptor[];
    readonly pendingUdid: DeviceUdid;
    readonly pendingName: string;
  } | null>(null);

  const [pendingDevice, setPendingDevice] = useState<PendingDeviceSelection | null>(null);
  // Memoized so React Compiler treats the descriptor as immutable; the callbacks below memoize on it.
  const attachedDevice = useMemo(
    () => resolveDisplayedDevice({ threadState, pending: pendingDevice }),
    [threadState, pendingDevice],
  );
  const availabilityView = resolveDeviceAvailabilityView(
    threadState?.availability ?? { kind: "available" },
  );

  // Adjusted during render when the reported attachment changes, so a stale optimistic pick never reaches a commit.
  const reportedUdid = threadState?.attachedDeviceUdid ?? null;
  const [pendingCheckedUdid, setPendingCheckedUdid] = useState(reportedUdid);
  if (pendingCheckedUdid !== reportedUdid) {
    setPendingCheckedUdid(reportedUdid);
    if (pendingDevice && reportedUdid !== pendingDevice.supersedes) setPendingDevice(null);
  }

  // A stable primitive, not the view object: a fresh object each render would restart the poll effect.
  const pollSetupState =
    availabilityView.kind === "blocked" && availabilityView.retryable ? "blocked" : null;

  // Re-seed when the socket reconnects: the device.event push carries no snapshot, so changes made during an outage are missed.
  useEffect(() => {
    let cancelled = false;
    const seed = () => {
      void ensureNativeApi()
        .device.getThreadState({ threadId })
        .then((state) => {
          if (!cancelled) upsertThreadState(state);
        })
        .catch(() => {});
    };
    seed();
    const unsubscribe = addWsTransportStateListener((state) => {
      if (state === "open") seed();
    });
    // Nothing pushes setup progress (Xcode install, licence, runtime happen outside Synara), so poll only while the checklist is up and retryable.
    let poll: ReturnType<typeof setInterval> | undefined;
    if (pollSetupState !== null) poll = setInterval(seed, DEVICE_SETUP_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(poll);
    };
  }, [threadId, upsertThreadState, pollSetupState]);

  const attachStatusLabel = attachedDevice
    ? deviceAttachStatusLabel({
        phase: threadState?.attachPhase,
        deviceState: attachedDevice.state,
        pendingSelection: pendingDevice !== null,
      })
    : null;

  const streamEnabled = shouldSubscribeToDeviceStream({
    runtimeMode,
    isVisible,
    attachedDevice,
  });

  // Resync is owned by the frame socket: device.attach on an already-attached device early-returns server-side.
  const {
    status: videoStatus,
    dimensions,
    geometry: streamedGeometry,
    sendTouch,
  } = useDeviceVideoStream({
    canvasRef,
    udid: streamEnabled && attachedDevice ? attachedDevice.udid : null,
    enabled: streamEnabled,
    onTouchError: () => {
      toastManager.add({
        type: "error",
        title: t("computer:theSimulatorDidNotAcceptThatInput"),
        description: "The input could not be delivered.",
      });
    },
  });

  const pickerEntries = useMemo(
    () =>
      buildDevicePickerEntries({
        devices: threadState?.devices ?? [],
        attachedDeviceUdid: threadState?.attachedDeviceUdid ?? null,
      }),
    [threadState?.devices, threadState?.attachedDeviceUdid],
  );

  const runDeviceAction = useCallback(async (action: () => Promise<void>, failureTitle: string) => {
    setBusy(true);
    await settleAttempt(
      action,
      (error) => {
        toastManager.add({
          type: "error",
          title: failureTitle,
          description: errorMessage(error, "The simulator did not respond."),
        });
      },
      () => setBusy(false),
    );
  }, []);

  const attachDevice = useCallback(
    async (udid: DeviceUdid) => {
      const api = ensureNativeApi();
      upsertThreadState(await api.device.attach({ threadId, udid }));
    },
    [threadId, upsertThreadState],
  );

  const selectDevice = useCallback(
    (entry: (typeof pickerEntries)[number]) => {
      const udid = entry.device.udid;
      if (entry.action.kind === "wait") return;
      setPendingDevice({ device: entry.device, supersedes: reportedUdid });
      void runDeviceAction(async () => {
        try {
          if (entry.action.kind === "boot-then-attach") {
            const result = await ensureNativeApi().device.boot({ udid });
            if (result.kind === "boot-limit-reached") {
              setPendingDevice(null);
              setBootLimit({
                limit: result.limit,
                candidates: result.synaraBooted,
                pendingUdid: udid,
                pendingName: entry.device.name,
              });
              return;
            }
          }
          await attachDevice(udid);
        } catch (error) {
          setPendingDevice(null);
          throw error;
        }
      }, "Could not open that simulator");
    },
    [attachDevice, reportedUdid, runDeviceAction],
  );

  const shutdownForBootLimit = useCallback(
    (candidate: DeviceDescriptor) => {
      const pending = bootLimit;
      setBootLimit(null);
      if (!pending) return;
      const requested = threadState?.devices.find((device) => device.udid === pending.pendingUdid);
      if (requested) setPendingDevice({ device: requested, supersedes: reportedUdid });
      void runDeviceAction(async () => {
        try {
          const api = ensureNativeApi();
          await api.device.shutdown({ udid: candidate.udid });
          const result = await api.device.boot({ udid: pending.pendingUdid });
          if (result.kind === "boot-limit-reached") {
            setPendingDevice(null);
            setBootLimit({ ...pending, limit: result.limit, candidates: result.synaraBooted });
            return;
          }
          await attachDevice(pending.pendingUdid);
        } catch (error) {
          setPendingDevice(null);
          throw error;
        }
      }, "Could not free a simulator slot");
    },
    [attachDevice, bootLimit, reportedUdid, runDeviceAction, threadState?.devices],
  );

  const detachDevice = useCallback(() => {
    setPendingDevice(null);
    void runDeviceAction(async () => {
      upsertThreadState(await ensureNativeApi().device.detach({ threadId }));
    }, "Could not detach the simulator");
  }, [runDeviceAction, threadId, upsertThreadState]);

  const shutdownAttached = useCallback(() => {
    if (!attachedDevice) return;
    void runDeviceAction(async () => {
      await ensureNativeApi().device.shutdown({ udid: attachedDevice.udid });
    }, "Could not shut down the simulator");
  }, [attachedDevice, runDeviceAction]);

  const pressButton = useCallback(
    (button: DeviceHardwareButton) => {
      if (!attachedDevice) return;
      void runDeviceAction(async () => {
        await ensureNativeApi().device.pressButton({ udid: attachedDevice.udid, button });
      }, "Could not press that button");
    },
    [attachedDevice, runDeviceAction],
  );

  const [recording, setRecording] = useState(createDeviceRecordingState);

  const attachedDeviceState = attachedDevice?.state;
  const [recordingDeviceState, setRecordingDeviceState] = useState(attachedDeviceState);
  if (recordingDeviceState !== attachedDeviceState) {
    setRecordingDeviceState(attachedDeviceState);
    if (attachedDeviceState !== "booted") {
      setRecording((state) => stepDeviceRecording(state, { kind: "device-lost" }));
    }
  }

  const toggleRecording = useCallback(() => {
    if (!attachedDevice) return;
    const intent = deviceRecordingClickIntent(recording);
    if (!intent) return;
    const udid = attachedDevice.udid;
    const api = ensureNativeApi();

    if (intent === "start") {
      setRecording((state) => stepDeviceRecording(state, { kind: "start-requested" }));
      void api.device
        .startRecording({ udid })
        .then((result) => {
          setRecording((state) =>
            stepDeviceRecording(state, {
              kind: "started",
              path: result.path,
              startedAtMs: Date.parse(result.startedAt),
            }),
          );
        })
        .catch((error: unknown) => {
          setRecording((state) => stepDeviceRecording(state, { kind: "failed" }));
          toastManager.add({
            type: "error",
            title: t("computer:couldNotStartRecording"),
            description: errorMessage(error, "The simulator did not start recording."),
          });
        });
      return;
    }

    setRecording((state) => stepDeviceRecording(state, { kind: "stop-requested" }));
    void api.device
      .stopRecording({ udid })
      .then((result) => {
        setRecording((state) => stepDeviceRecording(state, { kind: "stopped" }));
        toastManager.add({
          type: "success",
          title: t("computer:recordingSaved"),
          description: result.path,
          data: { copyText: result.path },
        });
      })
      .catch((error: unknown) => {
        setRecording((state) => stepDeviceRecording(state, { kind: "failed" }));
        toastManager.add({
          type: "error",
          title: t("computer:couldNotStopRecording"),
          description: errorMessage(error, "The recording may be incomplete."),
        });
      });
  }, [attachedDevice, recording, t]);

  const saveScreenshot = useCallback(() => {
    if (!attachedDevice) return;
    void runDeviceAction(async () => {
      const shot = await ensureNativeApi().device.screenshot({
        udid: attachedDevice.udid,
        save: true,
      });
      // copyText expands the toast past its compact (title-only) form and puts the path on the clipboard.
      toastManager.add({
        type: "success",
        title: t("computer:screenshotSaved"),
        description: shot.path ?? shot.name,
        ...(shot.path ? { data: { copyText: shot.path } } : {}),
      });
    }, "Could not save the screenshot");
  }, [attachedDevice, runDeviceAction, t]);

  const activeTouchRef = useRef<{
    readonly pointerId: number;
    readonly live: boolean;
    readonly startPoint: DevicePoint;
    lastPoint: DevicePoint;
    readonly startedAt: number;
    pendingMove: DevicePoint | null;
    moveRaf: number | null;
  } | null>(null);

  const attachedUdid = attachedDevice?.udid ?? null;
  useEffect(() => {
    return () => {
      const active = activeTouchRef.current;
      activeTouchRef.current = null;
      if (!active) return;
      if (active.moveRaf !== null) cancelAnimationFrame(active.moveRaf);
    };
  }, [attachedUdid, streamEnabled]);

  // Frames arrive in pixels (3x on Retina) but the backend injects points; without this, taps land off-screen where the helper clamps silently.
  const [measuredPointSize, setMeasuredPointSize] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const geometry = streamedGeometry ?? attachedDevice?.geometry;

  const needsMeasuredPointSize = attachedDevice?.geometry === undefined;

  const measuredPointSizeKey = `${attachedUdid ?? ""}\u0000${attachedDevice?.state ?? ""}\u0000${needsMeasuredPointSize}`;
  const [measuredPointSizeFor, setMeasuredPointSizeFor] = useState(measuredPointSizeKey);
  if (measuredPointSizeFor !== measuredPointSizeKey) {
    setMeasuredPointSizeFor(measuredPointSizeKey);
    setMeasuredPointSize(null);
  }

  useEffect(() => {
    if (!attachedUdid || attachedDevice?.state !== "booted" || !needsMeasuredPointSize) return;
    let cancelled = false;
    void ensureNativeApi()
      .device.describeUi({ udid: attachedUdid })
      .then((result) => {
        if (cancelled) return;
        const { width, height } = result.root.frame;
        if (width > 0 && height > 0) setMeasuredPointSize({ width, height });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [attachedUdid, attachedDevice?.state, needsMeasuredPointSize]);

  const devicePointSize = resolveDevicePointSize({
    framePixelWidth: dimensions?.width ?? 0,
    framePixelHeight: dimensions?.height ?? 0,
    geometry,
    measured: measuredPointSize,
  });

  // The frame is drawn in device pixels. Derived from the point size rather
  // than the stream's frame dimensions so the chassis keeps its shape before
  // the first frame arrives and across stream restarts.
  const deviceKind = attachedDevice ? deviceKindFor(attachedDevice) : "iPhone";
  const deviceScale = geometry?.scale ?? RESOLUTION_SCALE[deviceKind];
  const devicePixelSize = devicePointSize
    ? {
        width: Math.round(devicePointSize.width * deviceScale),
        height: Math.round(devicePointSize.height * deviceScale),
      }
    : null;

  const pointFromEvent = useCallback(
    (event: { offsetX: number; offsetY: number }): DevicePoint | null => {
      const canvas = canvasRef.current;
      if (!canvas || !dimensions) return null;
      const pointSize = resolveDevicePointSize({
        framePixelWidth: dimensions.width,
        framePixelHeight: dimensions.height,
        geometry,
        measured: measuredPointSize,
      });
      // offsetX/offsetY, not clientX minus the bounding rect: the canvas may be rotated, and offsets are in the target's pre-transform box.
      return canvasPointToDevicePoint(
        {
          frameWidth: dimensions.width,
          frameHeight: dimensions.height,
          displayWidth: canvas.clientWidth,
          displayHeight: canvas.clientHeight,
          ...(pointSize
            ? { devicePointWidth: pointSize.width, devicePointHeight: pointSize.height }
            : {}),
        },
        event.offsetX,
        event.offsetY,
      );
    },
    [dimensions, measuredPointSize, geometry],
  );

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (!attachedDevice || event.button !== 0) return;
      const point = pointFromEvent(event.nativeEvent);
      if (!point) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();

      const previous = activeTouchRef.current;
      if (previous) {
        if (previous.moveRaf !== null) cancelAnimationFrame(previous.moveRaf);
        if (previous.live) sendTouch("up", previous.lastPoint.x, previous.lastPoint.y);
      }

      const live = sendTouch("down", point.x, point.y);
      activeTouchRef.current = {
        pointerId: event.pointerId,
        live,
        startPoint: point,
        lastPoint: point,
        startedAt: performance.now(),
        pendingMove: null,
        moveRaf: null,
      };
    },
    [attachedDevice, pointFromEvent, sendTouch],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const active = activeTouchRef.current;
      if (!active || !active.live || active.pointerId !== event.pointerId) return;
      const point = pointFromEvent(event.nativeEvent);
      if (!point) return;
      if (point.x === active.lastPoint.x && point.y === active.lastPoint.y) return;
      active.pendingMove = point;
      if (active.moveRaf !== null) return;
      active.moveRaf = requestAnimationFrame(() => {
        active.moveRaf = null;
        const move = active.pendingMove;
        active.pendingMove = null;
        if (!move || activeTouchRef.current !== active) return;
        active.lastPoint = move;
        sendTouch("move", move.x, move.y);
      });
    },
    [pointFromEvent, sendTouch],
  );

  const finishPointer = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
      const active = activeTouchRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      activeTouchRef.current = null;
      if (active.moveRaf !== null) {
        cancelAnimationFrame(active.moveRaf);
        active.moveRaf = null;
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!attachedDevice) return;

      const endPoint = pointFromEvent(event.nativeEvent) ?? active.pendingMove ?? active.lastPoint;
      if (active.live) {
        if (
          !cancelled &&
          (endPoint.x !== active.lastPoint.x || endPoint.y !== active.lastPoint.y)
        ) {
          sendTouch("move", endPoint.x, endPoint.y);
        }
        sendTouch("up", endPoint.x, endPoint.y);
        return;
      }

      if (cancelled) return;
      const gesture = resolveDevicePointerGesture({
        from: active.startPoint,
        to: endPoint,
        durationMs: performance.now() - active.startedAt,
      });
      if (!gesture) return;

      const api = ensureNativeApi();
      const udid = attachedDevice.udid;
      const sent =
        gesture.kind === "tap"
          ? api.device.tap({ udid, x: gesture.point.x, y: gesture.point.y })
          : api.device.swipe({
              udid,
              fromX: gesture.from.x,
              fromY: gesture.from.y,
              toX: gesture.to.x,
              toY: gesture.to.y,
              durationMs: gesture.durationMs,
            });
      void sent.catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: t("computer:theSimulatorDidNotAcceptThatInput"),
          description: errorMessage(error, "The input could not be delivered."),
        });
      });
    },
    [attachedDevice, pointFromEvent, sendTouch, t],
  );

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => finishPointer(event, false),
    [finishPointer],
  );

  const handlePointerCancel = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => finishPointer(event, true),
    [finishPointer],
  );

  const handleKey = useCallback(
    (event: React.KeyboardEvent<HTMLCanvasElement>, direction: "down" | "up") => {
      if (!attachedDevice) return;

      const hardwareButton = resolveDeviceHardwareButtonShortcut(event);
      if (hardwareButton) {
        event.preventDefault();
        if (direction === "down") pressButton(hardwareButton);
        return;
      }
      // Every other Cmd chord belongs to Synara (Cmd+W, Cmd+R, dock shortcuts), so it is not injected.
      if (event.metaKey || event.ctrlKey) return;

      const keyCode = deviceHidUsageForKey(event.key);
      if (keyCode === null) return;
      event.preventDefault();
      void ensureNativeApi()
        .device.keyEvent({
          udid: attachedDevice.udid,
          keyCode,
          modifiers: deviceKeyModifiers(event),
          direction,
        })
        .catch(() => {});
    },
    [attachedDevice, pressButton],
  );

  const deviceControlsDisabled = !attachedDevice || attachedDevice.state !== "booted" || busy;

  const runRailAction = useCallback(
    (action: DeviceRailAction) => {
      switch (action) {
        case "home":
          pressButton("home");
          return;
        case "screenshot":
          saveScreenshot();
          return;
        case "record":
          toggleRecording();
          return;
        case "rotate":
          setLandscape((current) => !current);
          return;
        case "shutdown":
          setShutdownConfirm(true);
          return;
        case "detach":
          detachDevice();
      }
    },
    [detachDevice, pressButton, saveScreenshot, toggleRecording],
  );

  const header = (
    <DockPaneHeader
      variant="embedded"
      onClose={props.onClosePanel}
      closeLabel={t("computer:closeSimulatorPanel")}
      title={
        availabilityView.kind === "blocked" ? (
          <span className="truncate px-2 font-medium text-muted-foreground text-ui leading-snug">
            {t("computer:iOSSimulator")}
          </span>
        ) : (
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="sm" className="min-w-0 gap-1" disabled={busy}>
                  <span className="truncate">
                    {attachedDevice?.name ?? t("computer:chooseASimulator")}
                  </span>
                  <ChevronDownIcon />
                </Button>
              }
            />
            <ComposerPickerMenuPopup align="start">
              {pickerEntries.length === 0 ? (
                <MenuItem disabled>{t("computer:noSimulatorsFound")}</MenuItem>
              ) : (
                pickerEntries.map((entry) => (
                  <MenuItem
                    key={entry.device.udid}
                    disabled={entry.action.kind === "wait"}
                    onClick={() => selectDevice(entry)}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="truncate">{entry.device.name}</span>
                      <span className="ml-auto shrink-0 text-muted-foreground text-ui leading-snug">
                        {entry.detail}
                      </span>
                      {entry.attached ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                    </span>
                  </MenuItem>
                ))
              )}
            </ComposerPickerMenuPopup>
          </Menu>
        )
      }
    />
  );

  const screen = (() => {
    if (availabilityView.kind === "blocked") {
      const action = resolveDeviceSetupAction(availabilityView.steps);
      return (
        <DeviceSetupScreen
          title={availabilityView.title}
          description={availabilityView.description}
          steps={availabilityView.steps}
          checkingLabel={
            availabilityView.retryable ? deviceSetupCheckingLabel(availabilityView.steps) : null
          }
          footnote={
            availabilityView.steps.length > 0
              ? "Xcode is a free download from Apple and needs about 10 GB of disk space."
              : null
          }
          action={
            action
              ? {
                  label: action.label,
                  onClick: () => {
                    void ensureNativeApi().shell.openExternal(action.url);
                  },
                }
              : null
          }
        />
      );
    }

    if (!attachedDevice) {
      return <DeviceEmptyScreen message={t("computer:chooseASimulatorToStartStreamingItHere")} />;
    }

    return (
      <>
        {/*
          Keep the canvas mounted under the attach overlay: the frame socket
          can deliver the helper's only idle-screen frame before attach metadata
          clears. Dropping that frame can leave the pane connecting forever.
          biome-ignore lint/a11y/noNoninteractiveElementInteractions: the canvas
          is the device surface; pointer and key handlers are the feature.
        */}
        <canvas
          key={attachedDevice.udid}
          ref={canvasRef}
          tabIndex={0}
          aria-label={t("computer:screen", { value0: attachedDevice.name })}
          className={cn(
            "h-full w-full object-cover outline-none ring-inset will-change-transform focus-visible:ring-2 focus-visible:ring-ring/70",
            videoStatus.kind !== "streaming" && "invisible",
          )}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onKeyDown={(event) => handleKey(event, "down")}
          onKeyUp={(event) => handleKey(event, "up")}
        />
        {runtimeMode === "live" &&
        (videoStatus.kind === "idle" || videoStatus.kind === "connecting") &&
        attachStatusLabel ? (
          <div className="pointer-events-none absolute inset-0">
            <DeviceBootingScreen deviceName={attachedDevice.name} label={attachStatusLabel} />
          </div>
        ) : videoStatus.kind !== "streaming" ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-[12%]">
            <DeviceVideoOverlay
              status={videoStatus}
              label={attachStatusLabel ?? t("computer:connecting")}
              runtimeMode={runtimeMode}
              {...(props.onRequestLive ? { onRequestLive: props.onRequestLive } : {})}
            />
          </div>
        ) : null}
        {availabilityView.kind === "degraded" ? (
          <p
            role="status"
            className="absolute inset-x-[6%] top-[4%] rounded-full bg-black/70 px-2.5 py-1 text-center text-ui-2xs text-white/75 backdrop-blur-sm"
          >
            {availabilityView.notice}
          </p>
        ) : null}
      </>
    );
  })();

  return (
    <DiffPanelShell mode={props.mode} header={header}>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-3 py-3">
        <div aria-hidden className={DEVICE_RAIL_HEIGHT_CLASS} />
        <DeviceScreen
          className="min-h-0 w-full flex-1"
          kind={deviceKind}
          pixelWidth={devicePixelSize?.width}
          pixelHeight={devicePixelSize?.height}
          buttonsDisabled={deviceControlsDisabled}
          onPressButton={pressButton}
          landscape={landscape}
        >
          {screen}
        </DeviceScreen>
        {/* Above the device's shadow, not beside it: a rail in normal flow cut a hard line across the shadow. */}
        <div className="relative z-10">
          <DeviceControlRail
            disabled={deviceControlsDisabled}
            recording={isDeviceRecordingActive(recording)}
            landscape={landscape}
            onAction={runRailAction}
          />
        </div>
      </div>

      <p
        role="status"
        className={cn(
          "line-clamp-2 flex shrink-0 items-center px-3 text-destructive text-ui leading-snug transition-opacity duration-220 motion-reduce:transition-none",
          threadState?.lastError
            ? "border-border border-t opacity-100"
            : "border-transparent border-t opacity-0",
        )}
        style={{ height: "1.875rem" }}
      >
        {threadState?.lastError ?? ""}
      </p>

      <DeviceBootLimitDialog
        state={bootLimit}
        deviceName={bootLimit?.pendingName ?? "that simulator"}
        onDismiss={() => setBootLimit(null)}
        onShutdown={shutdownForBootLimit}
      />

      <AlertDialog open={shutdownConfirm} onOpenChange={setShutdownConfirm}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("computer:shutDown")} {attachedDevice?.name ?? t("computer:thisSimulator")}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("computer:anythingRunningOnTheSimulatorClosesBootingItAgain")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" size="sm" />}>
              {t("common:form_cancel")}
            </AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setShutdownConfirm(false);
                shutdownAttached();
              }}
            >
              {t("computer:shutDown")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </DiffPanelShell>
  );
}

function DeviceVideoOverlay(props: {
  status: ReturnType<typeof useDeviceVideoStream>["status"];
  label: string;
  runtimeMode: DockPaneRuntimeMode;
  onRequestLive?: () => void;
}) {
  const { t } = useTranslation();

  const { status } = props;

  if (props.runtimeMode === "preview") {
    return (
      <button
        type="button"
        className="pointer-events-auto rounded-full bg-white/95 px-3 py-1.5 font-medium text-ui-xs text-black"
        onClick={props.onRequestLive}
      >
        {t("computer:showTheLiveSimulator")}
      </button>
    );
  }

  if (status.kind === "unsupported") {
    return (
      <p className="text-balance text-center text-ui-xs text-white/70 leading-snug">
        {t("computer:thisBrowserCannotDecodeTheSimulatorStreamChromeEdge")}
      </p>
    );
  }

  if (status.kind === "error") {
    return (
      <p className="text-balance text-center text-ui-xs text-white/70 leading-snug">
        {status.message}
      </p>
    );
  }

  return (
    <span className="flex items-center gap-1.5 text-ui-xs text-white/45">
      <LoaderCircleIcon className="size-3 animate-spin motion-reduce:animate-none" />
      {props.label}
    </span>
  );
}

function DeviceBootLimitDialog(props: {
  state: {
    readonly limit: number;
    readonly candidates: readonly DeviceDescriptor[];
  } | null;
  deviceName: string;
  onDismiss: () => void;
  onShutdown: (candidate: DeviceDescriptor) => void;
}) {
  const { t } = useTranslation();

  const { state } = props;

  return (
    <Dialog open={state !== null} onOpenChange={(open) => (open ? undefined : props.onDismiss())}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {t("computer:shutDownASimulatorToStart")} {props.deviceName}
          </DialogTitle>
          <DialogDescription>
            {t("computer:synaraKeepsAtMost")} {state?.limit ?? 0}{" "}
            {t("computer:simulatorsRunningAtOnceBecauseEachOneHoldsA")} {props.deviceName}{" "}
            {t("computer:startsInItsPlace")}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1">
          {(state?.candidates ?? []).map((candidate) => (
            <li key={candidate.udid}>
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-between"
                onClick={() => props.onShutdown(candidate)}
              >
                <span className="truncate">
                  {t("computer:shutDown")} {candidate.name}
                </span>
                <span className="shrink-0 text-muted-foreground text-ui leading-snug">
                  {candidate.runtime}
                </span>
              </Button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={props.onDismiss}>
            {t("computer:keepThemAllRunning")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
