import { MODEL_SCREEN_IMAGE_MAX_DIMENSION } from "@synara/shared/modelImageBudget";
import {
  COMPUTER_DELIVERY_PATH_MAX_LENGTH,
  COMPUTER_MESSAGE_MAX_LENGTH,
  type ComputerAccessibilityTreeApp,
  type ComputerAccessibilityTreeWindow,
  type ComputerActionResult,
  type ComputerApp,
  type ComputerAvailability,
  type ComputerBuildSignature,
  type ComputerCapabilities,
  type ComputerCursorPosition,
  type ComputerDeliveryVerification,
  type ComputerHealth,
  type ComputerId,
  type ComputerInputModifier,
  type ComputerInputPause,
  type ComputerLaunchAppResult,
  type ComputerPermission,
  type ComputerPoint,
  type ComputerRect,
  type ComputerScreenSize,
  type ComputerSpaceInventory,
  type ComputerScreenshot,
  type ComputerState,
  type ComputerTarget,
  type ComputerUiNode,
  type ComputerVerifyStateResult,
  type ComputerWindow,
  type ComputerZoomResult,
} from "@synara/contracts";

/**
 * Vision APIs downscale past about 1568 px, so the model would aim at an image the server never produced.
 * Synara downscales to 1536 itself and records the frame; smaller lost precision and cost extra re-screenshots.
 */
export const COMPUTER_AGENT_IMAGE_MAX_DIMENSION = MODEL_SCREEN_IMAGE_MAX_DIMENSION;
export const DEFAULT_COMPUTER_CAPTURE_MAX_DIMENSION = COMPUTER_AGENT_IMAGE_MAX_DIMENSION;
export const COMPUTER_ACTION_OBSERVATION_MAX_DIMENSION = COMPUTER_AGENT_IMAGE_MAX_DIMENSION;
/** Native per-side image limit enforced by the KWin capture path. */
export const MAX_COMPUTER_CAPTURE_MAX_DIMENSION = 16_384;
export const MAX_COMPUTER_CLIPBOARD_BYTES = 1024 * 1024;

export type ComputerClipboardPayload =
  | { readonly text: string }
  | { readonly imagePath: string }
  | { readonly filePath: string };

/** Shared because the frame socket, pane and thread state key the desktop by it; differing spellings would misroute frames. */
export const DEFAULT_COMPUTER_ID = "desktop";

export function assertComputerClipboardWriteFits(text: string): void {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= MAX_COMPUTER_CLIPBOARD_BYTES) return;
  throw new ComputerBackendError(
    `Clipboard text is ${bytes} bytes, past the ${MAX_COMPUTER_CLIPBOARD_BYTES} byte limit this tool writes.`,
  );
}

export type ComputerCaptureRequest =
  | { readonly kind: "window"; readonly windowId: string; readonly maxDimension?: number }
  | { readonly kind: "region"; readonly region: ComputerRect; readonly maxDimension?: number };

export interface ComputerStreamFrame {
  readonly sequence: number;
  readonly timestampMs: number;
  readonly keyframe: boolean;
  readonly codecConfig: boolean;
  readonly data: Uint8Array;
}

export interface ComputerResolvedTarget {
  readonly target: ComputerTarget;
  readonly point: ComputerPoint;
  readonly node: ComputerUiNode;
}

export type ComputerBackendState = ComputerState & {
  readonly reusedTree?: true;
  readonly readOnlyText?: readonly string[];
};

/** Offsets count the same units as AXSelectedTextRange and a JS string index, so an element's value is the coordinate space. */
export interface ComputerTextRange {
  readonly start: number;
  readonly length: number;
}

export type ComputerMenuTarget =
  | { readonly windowId: string }
  | { readonly bundleId: string }
  | { readonly app: string }
  | { readonly pid: number };

export type ComputerMenuBackendTarget =
  | { readonly windowId: string }
  | {
      readonly pid: number;
      readonly foregroundBundle?: string;
      readonly previousWindowId?: string | null;
    };

export interface ComputerBackendActionResult {
  readonly point?: ComputerPoint;
  /** Set when the display server moved the pointer off the requested point, as on multi-monitor layouts with gaps between outputs. */
  readonly clampedTo?: ComputerPoint;
  readonly windowId?: string;
  readonly value?: string;
  readonly deliveryPath?: string;
  readonly verified?: ComputerDeliveryVerification;
  readonly effect?: "not-dispatched" | "dispatched-unknown" | "verified";
  readonly scrollDelta?: { readonly deltaX: number; readonly deltaY: number };
}

export type ComputerBackendEvent =
  | { readonly type: "windows-changed"; readonly windows: readonly ComputerWindow[] }
  | { readonly type: "health-changed"; readonly health: ComputerHealth }
  | { readonly type: "capabilities-changed"; readonly capabilities: ComputerCapabilities }
  | {
      readonly type: "desktop-interrupted";
      readonly pauses: readonly string[];
    }
  | { readonly type: "frame"; readonly frame: ComputerStreamFrame };

export interface ComputerShieldTarget {
  readonly shieldId: string;
  readonly windowId: string;
  readonly frame: ComputerRect;
  readonly label: string;
}

export interface ComputerBrowserCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly task: { readonly threadId: string; readonly turnId?: string; readonly label?: string };
  readonly mutation: boolean;
  readonly signal: AbortSignal;
}

export interface ComputerBrowserCallResult {
  readonly content?: ReadonlyArray<Record<string, unknown>>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface ComputerBrowserBackend {
  call(call: ComputerBrowserCall): Promise<ComputerBrowserCallResult>;
  endThread?(threadId: string): Promise<void>;
}

export type ComputerFrameListener = (frame: ComputerStreamFrame) => void;
export type ComputerBackendEventListener = (event: ComputerBackendEvent) => void;

export class ComputerBackendError extends Error {
  readonly retryable: boolean;
  /** Supervision must stand down: retrying cannot boot a desktop the backend refused, and would respawn a window the human closed. */
  readonly dormant: boolean;
  readonly rejectedOperation: string | undefined;
  /** Flagged by the backend, not guessed from message text: the gateway turns exactly this into the setup card. */
  readonly setupRequired: boolean;
  readonly inputPause: ComputerInputPause | undefined;
  readonly controlRevoked: boolean;

  constructor(
    message: string,
    options: {
      readonly retryable?: boolean;
      readonly dormant?: boolean;
      readonly cause?: unknown;
      readonly rejectedOperation?: string;
      readonly setupRequired?: boolean;
      readonly inputPause?: ComputerInputPause;
      readonly controlRevoked?: boolean;
    } = {},
  ) {
    super(message, options);
    this.name = "ComputerBackendError";
    this.retryable = options.retryable ?? false;
    this.dormant = options.dormant ?? false;
    this.rejectedOperation = options.rejectedOperation;
    this.setupRequired = options.setupRequired ?? false;
    this.inputPause = options.inputPause;
    this.controlRevoked = options.controlRevoked ?? false;
  }
}

export const NO_COMPUTER_CAPABILITIES: ComputerCapabilities = {
  windows: false,
  windowBounds: false,
  stacking: false,
  capture: false,
  input: false,
  clipboard: false,
  focus: false,
  raise: false,
  ghostCursor: false,
  visibleDesktop: false,
};

export type ComputerAgentDialect = "linux" | "macos";

export interface ComputerBackend {
  readonly supportsForegroundAppMenu?: boolean;
  readonly agentDialect?: ComputerAgentDialect;
  readonly computerId: ComputerId;
  /** Must stay side-effect free: boot and thread-state seeding call this for every user on every launch. */
  probeAvailability(): Promise<ComputerAvailability>;
  availability(options?: { readonly refresh?: boolean }): Promise<ComputerAvailability>;

  provision?(): Promise<string>;
  health(): ComputerHealth;
  capabilities(): ComputerCapabilities;
  missingPermissions?(): Promise<readonly ComputerPermission[]>;
  buildSignature?(): ComputerBuildSignature | undefined;
  listWindows(options?: {
    readonly fresh?: boolean;
    readonly requireComplete?: boolean;
  }): Promise<readonly ComputerWindow[]>;
  readAppWindow?(pid: number, bundleId: string): Promise<string | undefined>;
  listSpaces?(): Promise<ComputerSpaceInventory>;
  getScreenSize(): Promise<ComputerScreenSize>;
  getState(options: {
    readonly includeScreenshot?: boolean;
    readonly includeTree?: boolean;
    readonly windowId?: string;
    readonly expectedWindowTitle?: string;
    /** Internal target resolution may reuse a recent tree; dispatch validates the element natively so a stale candidate fails closed. */
    readonly reuseRecentTree?: boolean;
  }): Promise<ComputerBackendState>;
  captureScreenshot(request: ComputerCaptureRequest): Promise<ComputerScreenshot>;
  focusWindow?(windowId: string): Promise<void>;
  /** Restack without moving keyboard focus, since focus alone routes input to a buried window the human cannot see. */
  raiseWindow?(windowId: string): Promise<void>;
  clearFocusWindow?(): Promise<void>;
  setDrivingAgent?(name: string | null): Promise<void>;
  setCursorActivity?(text: string | null): Promise<void>;
  launchApp(
    app: string,
    args: readonly string[],
    options?: {
      readonly hidden?: boolean;
    },
  ): Promise<ComputerLaunchAppResult>;
  checkInputReady?(windowId: string): Promise<void>;
  waitForSettle?(options: {
    readonly windowId: string;
    readonly timeoutMs: number;
    readonly quietMs: number;
  }): Promise<{
    readonly settled: boolean;
    readonly waitedMs: number;
    readonly eventsSeen?: number;
  }>;
  listApps?(): Promise<readonly ComputerApp[]>;
  setWindowFrame?(
    windowId: string,
    frame: ComputerRect,
  ): Promise<ComputerBackendActionResult | void>;
  invokeMenu?(
    target: ComputerMenuBackendTarget,
    path: readonly string[],
  ): Promise<ComputerBackendActionResult | void>;
  verifyState?(
    windowId: string,
    expect: readonly Record<string, unknown>[],
  ): Promise<ComputerVerifyStateResult>;
  zoomWindow?(windowId: string, region: ComputerRect): Promise<ComputerZoomResult>;
  getAccessibilityTree?(windowId?: string): Promise<{
    readonly apps: readonly ComputerAccessibilityTreeApp[];
    readonly windows: readonly ComputerAccessibilityTreeWindow[];
    readonly truncated: boolean;
  }>;
  getCursorPosition?(
    windowId?: string,
  ): Promise<Omit<ComputerCursorPosition, "computerId" | "availability">>;
  setWindowMinimized?(
    windowId: string,
    minimized: boolean,
  ): Promise<ComputerBackendActionResult | void>;
  setAppVisibility?(pid: number, hidden: boolean): Promise<ComputerBackendActionResult | void>;
  killApp?(pid: number): Promise<ComputerBackendActionResult | void>;
  /** Backends that inject at a screen coordinate ignore windowId; backends that post to a window by id use it as the delivery target. */
  supportsAction?(target: ComputerResolvedTarget, action: string): boolean;
  click(
    point: ComputerPoint,
    windowId?: string,
    modifiers?: readonly ComputerInputModifier[],
  ): Promise<ComputerBackendActionResult | void>;
  doubleClick(
    point: ComputerPoint,
    windowId?: string,
    modifiers?: readonly ComputerInputModifier[],
  ): Promise<ComputerBackendActionResult | void>;
  tripleClick?(
    point: ComputerPoint,
    windowId?: string,
    modifiers?: readonly ComputerInputModifier[],
  ): Promise<ComputerBackendActionResult | void>;
  rightClick(
    point: ComputerPoint,
    windowId?: string,
    modifiers?: readonly ComputerInputModifier[],
  ): Promise<ComputerBackendActionResult | void>;
  moveCursor(point: ComputerPoint, windowId?: string): Promise<ComputerBackendActionResult | void>;
  drag(
    from: ComputerPoint,
    to: ComputerPoint,
    durationMs: number,
    windowId?: string,
  ): Promise<ComputerBackendActionResult | void>;
  scroll(
    point: ComputerPoint | null,
    deltaX: number,
    deltaY: number,
    windowId?: string,
    modifiers?: readonly ComputerInputModifier[],
    target?: ComputerResolvedTarget,
  ): Promise<ComputerBackendActionResult | void>;
  readonly focusNeutralSemanticText?: boolean;
  readonly exactTargetBackgroundInput?: boolean;
  typeText(
    text: string,
    windowId?: string,
    target?: ComputerResolvedTarget,
  ): Promise<ComputerBackendActionResult | void>;
  pressKey(
    key: string,
    windowId?: string,
    target?: ComputerResolvedTarget,
  ): Promise<ComputerBackendActionResult | void>;
  hotkey(
    keys: readonly string[],
    windowId?: string,
    target?: ComputerResolvedTarget,
  ): Promise<ComputerBackendActionResult | void>;
  /** Toolkits bind the data device to the primary seat, so the clipboard is shared with the human and no agent-private one exists. */
  readClipboard?(): Promise<string>;
  writeClipboard?(text: string): Promise<void>;
  prepareClipboardPaste?(payload: ComputerClipboardPayload): Promise<() => Promise<boolean>>;
  setValue(
    target: ComputerResolvedTarget,
    value: string,
  ): Promise<ComputerBackendActionResult | void>;
  performAction(
    target: ComputerResolvedTarget,
    action: string,
  ): Promise<ComputerBackendActionResult | void>;
  selectText(
    target: ComputerResolvedTarget,
    range: ComputerTextRange,
  ): Promise<ComputerBackendActionResult | void>;
  onEvent?(listener: ComputerBackendEventListener): () => void;
  attachStream(listener: ComputerFrameListener): Promise<void>;
  detachStream(): Promise<void>;
  requestKeyframe?(): Promise<void>;
  engageShield?(target: ComputerShieldTarget): Promise<string>;
  releaseShield?(shieldId: string): Promise<void>;
  releaseAllShields?(): Promise<void>;
  stopInput?(task?: { readonly threadId: string; readonly turnId?: string }): Promise<void>;
  endTask?(threadId: string, turnId?: string): Promise<void>;
  readonly browser?: ComputerBrowserBackend;
  dispose(): Promise<void> | void;
}

export function intersectComputerRects(
  first: ComputerRect,
  second: ComputerRect,
): ComputerRect | undefined {
  const left = Math.max(first.x, second.x);
  const top = Math.max(first.y, second.y);
  const right = Math.min(first.x + first.width, second.x + second.width);
  const bottom = Math.min(first.y + first.height, second.y + second.height);
  if (right <= left || bottom <= top) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Clamp because backend error text (D-Bus payloads, plugin diagnostics) may be empty or oversized and must not fail the state payload. */
export function clampComputerMessage(text: string, fallback: string): string {
  const trimmed = text.trim();
  const message = trimmed.length > 0 ? trimmed : fallback;
  return message.length > COMPUTER_MESSAGE_MAX_LENGTH
    ? `${message.slice(0, COMPUTER_MESSAGE_MAX_LENGTH - 1)}…`
    : message;
}

export function computerBackendActionResult(
  computerId: string,
  action: string,
  result: ComputerBackendActionResult | void,
): ComputerActionResult {
  return {
    computerId,
    action,
    ...(result?.point ? { point: result.point } : {}),
    ...(result?.clampedTo ? { clampedTo: result.clampedTo } : {}),
    ...(result?.windowId ? { windowId: result.windowId } : {}),
    ...(result?.value !== undefined ? { value: result.value } : {}),
    // Clamped here because the path is copied verbatim from a helper reply and an over-long one would fail encoding a completed action.
    ...(result?.deliveryPath !== undefined && result.verified !== undefined
      ? {
          delivery: {
            path: result.deliveryPath.slice(0, COMPUTER_DELIVERY_PATH_MAX_LENGTH),
            verified: result.verified,
            ...(result.effect ? { effect: result.effect } : {}),
          },
        }
      : {}),
  } as ComputerActionResult;
}
