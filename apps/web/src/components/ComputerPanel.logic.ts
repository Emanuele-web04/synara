import {
  COMPUTER_MAC_BACKEND,
  COMPUTER_NESTED_KWIN_BACKEND,
  type ComputerActionEvent,
  type ComputerAvailability,
  type ComputerFrameHeader,
  type ComputerHealth,
  type ComputerStatusResult,
  type ComputerWindow,
  type ThreadComputerState,
} from "@synara/contracts";
import { t } from "~/i18n";
import {
  COMPUTER_TOOL_TITLE_KEYS,
  computerToolName,
  localizedComputerPermissions,
} from "../lib/computerToolPresentation";

export interface ComputerFrameGateState {
  readonly lastSequence: number | null;
}

export type ComputerFrameGateAction = "ignore" | "drop-stale" | "decode";

export interface ComputerFrameGateStep {
  readonly state: ComputerFrameGateState;
  readonly action: ComputerFrameGateAction;
  readonly requestResync: boolean;
}

const UINT32_MODULUS = 0x1_0000_0000;
const UINT32_HALF_RANGE = 0x8000_0000;

export function createComputerFrameGateState(): ComputerFrameGateState {
  return { lastSequence: null };
}

export function stepComputerFrameGate(
  state: ComputerFrameGateState,
  header: Pick<ComputerFrameHeader, "computerId" | "sequence">,
  expectedComputerId: string,
): ComputerFrameGateStep {
  if (header.computerId !== expectedComputerId) {
    return { state, action: "ignore", requestResync: false };
  }

  if (state.lastSequence === null) {
    return { state: { lastSequence: header.sequence }, action: "decode", requestResync: false };
  }

  const distance = (header.sequence - state.lastSequence + UINT32_MODULUS) % UINT32_MODULUS;
  if (distance === 0 || distance >= UINT32_HALF_RANGE) {
    return { state, action: "drop-stale", requestResync: false };
  }

  return {
    state: { lastSequence: header.sequence },
    action: "decode",
    requestResync: distance > 1,
  };
}

/** The server does not connect at boot, so after every launch health reads non-connected with a clean record until something uses the desktop. */
export function computerBackendIsIdle(health: ComputerHealth | undefined): boolean {
  return (
    health?.status === "unavailable" &&
    health.consecutiveFailures === 0 &&
    health.lastFailure === undefined
  );
}

export type ComputerAvailabilityView =
  | { readonly kind: "checking"; readonly title: string; readonly description: string }
  | { readonly kind: "ready"; readonly title: string; readonly description: string }
  | {
      readonly kind: "blocked";
      readonly title: string;
      readonly description: string;
    };

/** grantsConfirmed is OS evidence from the native grant check; the server cannot know it before its backend starts. */
export function resolveComputerAvailabilityView(
  availability: ComputerAvailability | undefined,
  health?: ComputerHealth,
  grantsConfirmed = false,
): ComputerAvailabilityView {
  if (health?.status === "reconnecting") {
    return {
      kind: "checking",
      title: t("computer:availabilityReconnecting"),
      description: health.lastFailure ? health.lastFailure.message : t("computer:reconnectingNote"),
    };
  }
  if (!availability) {
    return {
      kind: "checking",
      title: t("computer:availabilityChecking"),
      description: t("computer:availabilityWaiting"),
    };
  }
  if (availability.kind === "available") {
    if (grantsConfirmed && computerBackendIsIdle(health)) {
      return {
        kind: "ready",
        title: t("computer:availabilityGranted"),
        description: t("computer:availabilityConnectOnUse"),
      };
    }
    if (health && health.status !== "connected") {
      return {
        kind: "checking",
        title: t("computer:availabilityUnchecked"),
        description: t("computer:availabilityCheckSetup"),
      };
    }
    if (health?.captureAvailable === false) {
      return {
        kind: "blocked",
        title: t("computer:availabilityCaptureUnavailable"),
        description: t("computer:availabilityCaptureSetup"),
      };
    }
    return {
      kind: "ready",
      title: t("computer:availabilityConnected"),
      description: t("computer:availabilityReady"),
    };
  }
  if (availability.kind === "unsupported-platform") {
    return {
      kind: "blocked",
      title: t("computer:availabilityUnavailable"),
      description: t("computer:availabilityUnsupported", { platform: availability.platform }),
    };
  }
  if (availability.kind === "permission-required") {
    return {
      kind: "blocked",
      title: t("computer:availabilityNeedsPermissions", {
        permissions: localizedComputerPermissions(availability.missing),
      }),
      description: availability.message,
    };
  }
  return {
    kind: "blocked",
    title: t("computer:availabilityUnavailable"),
    description: availability.message,
  };
}

export type ComputerSetupProbe = Pick<
  ComputerStatusResult,
  "availability" | "health" | "capabilities" | "provisionable"
>;

export function computerStatusNeedsSetup(
  status: ComputerSetupProbe | undefined,
  grantsConfirmed = false,
): boolean {
  if (!status) return false;
  if (status.availability.kind === "unsupported-platform") return false;
  const idle = grantsConfirmed && computerBackendIsIdle(status.health);
  return (
    (status.provisionable === true && status.health.status !== "connected" && !idle) ||
    status.availability.kind === "backend-unavailable" ||
    status.availability.kind === "permission-required" ||
    (status.health.captureAvailable === false && !idle) ||
    !status.capabilities.input ||
    !status.capabilities.capture
  );
}

export const COMPUTER_RECONNECTING_NOTE =
  "The desktop backend dropped out and is being reconnected.";

export function computerReconnectsNote(health: ComputerHealth | undefined): string | null {
  const reconnects = health?.reconnects ?? 0;
  if (reconnects <= 0) return null;
  return reconnects === 1
    ? t("computer:reconnectsOnce")
    : t("computer:reconnectsCount", { count: reconnects });
}

export function computerCanvasLabel(input: {
  readonly availability: ComputerAvailability | undefined;
  readonly visibleDesktop: boolean;
}): string {
  const backend = input.availability?.kind === "available" ? input.availability.backend : undefined;
  if (backend === COMPUTER_MAC_BACKEND) return t("computer:canvasThisMac");
  if (backend === COMPUTER_NESTED_KWIN_BACKEND) return t("computer:canvasAgentOwn");
  if (input.visibleDesktop) return t("computer:canvasThisComputer");
  return t("computer:canvasAgent");
}

export function computerActionLabel(
  action: Pick<ComputerActionEvent, "action" | "ok" | "message"> | undefined,
): string | null {
  if (!action) return null;
  const tool = computerToolName(action.action);
  const fallback = action.action
    .replace(/^computer[_.]/, "")
    .replace(/[_.]+/g, " ")
    .trim();
  if (!tool && fallback.length === 0) return null;
  const label = tool
    ? t(COMPUTER_TOOL_TITLE_KEYS[tool], { context: "computerTool" })
    : `${fallback[0]!.toUpperCase()}${fallback.slice(1)}`;
  if (action.ok) return label;
  return action.message
    ? t("computer:failed2", { label, message: action.message })
    : t("computer:failed", { label });
}

export function shouldSubscribeToComputerStream(input: {
  readonly runtimeMode: "live" | "preview";
  readonly isVisible: boolean;
  readonly threadState: ThreadComputerState | undefined;
}): boolean {
  return (
    input.runtimeMode === "live" &&
    input.isVisible &&
    input.threadState?.availability.kind === "available"
  );
}

export function computerActionStatusLabel(
  action: ComputerActionEvent | undefined,
  windows: readonly ComputerWindow[] | undefined,
): string | null {
  const label = computerActionLabel(action);
  if (!label) return null;
  const app = windows?.find((window) => window.id === action?.windowId)?.appName;
  const path = action?.delivery?.path;
  const delivery = path
    ? path.includes("foreground")
      ? t("computer:deliveryForeground")
      : t("computer:deliveryBackground")
    : undefined;
  return [label, app, delivery].filter(Boolean).join(" · ");
}
