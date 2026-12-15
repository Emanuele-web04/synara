import { Schema } from "effect";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";

export const COMPUTER_WS_METHODS = {
  getStatus: "computer.getStatus",
  getAuditHistory: "computer.getAuditHistory",
  // Separate from getStatus because reading status must never be what compiles a helper.
  provision: "computer.provision",
  listWindows: "computer.listWindows",
  getState: "computer.getState",
  getScreenSize: "computer.getScreenSize",
  launchApp: "computer.launchApp",
  click: "computer.click",
  doubleClick: "computer.doubleClick",
  rightClick: "computer.rightClick",
  moveCursor: "computer.moveCursor",
  drag: "computer.drag",
  scroll: "computer.scroll",
  typeText: "computer.typeText",
  pressKey: "computer.pressKey",
  hotkey: "computer.hotkey",
  setValue: "computer.setValue",
  performAction: "computer.performAction",
  selectText: "computer.selectText",
  getThreadState: "computer.getThreadState",
  setControlEnabled: "computer.setControlEnabled",
  subscribeEvents: "computer.subscribeEvents",
  // Separate from the tool surface: it must work with no agent turn in flight, and panes send resolved coordinates only.
  inputClick: "computer.input.click",
  inputScroll: "computer.input.scroll",
  inputKey: "computer.input.key",
} as const;

export const COMPUTER_WS_CHANNELS = {
  event: "computer.event",
} as const;

export const COMPUTER_ID_MAX_LENGTH = 128;
export const COMPUTER_TEXT_MAX_LENGTH = 16 * 1024;
export const COMPUTER_LABEL_MAX_LENGTH = 1_024;
export const COMPUTER_MESSAGE_MAX_LENGTH = 2_048;
/** The name comes verbatim off a helper reply; an over-long one would fail the encode of an action that happened. */
export const COMPUTER_DELIVERY_PATH_MAX_LENGTH = 64;
export const COMPUTER_WINDOW_LIST_MAX_LENGTH = 512;
export const COMPUTER_APP_LIST_MAX_LENGTH = 1_024;
/** Stacking metadata is an N-squared hint in the worst case, and no caller needs hundreds of occluders. */
export const COMPUTER_OCCLUDERS_MAX_LENGTH = 32;
/** The summary is composed from backend output (compiler stderr); unbounded, it would fail the encode of a successful provision. */
export const COMPUTER_PROVISION_SUMMARY_MAX_LENGTH = 4_096;
/** The tool layer advertises the same ceiling it validates against; a second literal there drifted from this one. */
export const COMPUTER_DRAG_MAX_DURATION_MS = 30_000;
export const COMPUTER_HOTKEY_MAX_KEYS = 16;
export const COMPUTER_KEY_NAME_MAX_LENGTH = 128;
export const COMPUTER_SEMANTIC_ACTION_MAX_LENGTH = 256;
/** Offsets count Unicode code units like AXSelectedTextRange and a JS string index; an element's value is the coordinate space. */
export const COMPUTER_SELECT_TEXT_RANGE_MAX = 4 * 1024 * 1024;

export const COMPUTER_CONTROL_DENIED_ACTIVITY_KIND = "computer.control-denied";

export const COMPUTER_SETUP_REQUIRED_ACTIVITY_KIND = "computer.setup-required";

export const COMPUTER_KWIN_BACKEND = "kwin";

/** Own name because the release hotkey does not apply: the nested compositor never hears the human's keys. */
export const COMPUTER_NESTED_KWIN_BACKEND = "nested-kwin";

export const COMPUTER_HYPRLAND_BACKEND = "hyprland";

/** Own name because the Linux release hotkey does not apply: the macOS release affordance is not a compositor global. */
export const COMPUTER_MAC_BACKEND = "mac";

// Compositor emergency-release chord; advertise only when backend is in COMPUTER_RELEASE_HOTKEY_BACKENDS.
export const COMPUTER_RELEASE_CONTROL_HOTKEY = "Meta+Shift+Esc";

export const COMPUTER_RELEASE_HOTKEY_BACKENDS: readonly string[] = [
  COMPUTER_KWIN_BACKEND,
  COMPUTER_HYPRLAND_BACKEND,
];

export const ComputerId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(COMPUTER_ID_MAX_LENGTH),
).check(Schema.isPattern(/^[A-Za-z0-9._:-]+$/));
export type ComputerId = typeof ComputerId.Type;

export const ComputerWindowId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(COMPUTER_ID_MAX_LENGTH),
);
export type ComputerWindowId = typeof ComputerWindowId.Type;

export const ComputerPermission = Schema.Literals([
  "accessibility",
  "screenRecording",
  "inputMonitoring",
]);
export type ComputerPermission = typeof ComputerPermission.Type;

/** macOS pins an ad-hoc signature's TCC grant to the cdhash, so a rebuild invalidates it while System Settings still shows it on. */
export const ComputerBuildSignature = Schema.Literals(["adhoc", "signed", "unknown"]);
export type ComputerBuildSignature = typeof ComputerBuildSignature.Type;

/**
 * bundleId names the app the grant is filed against (not the released Synara on .dev or .canary builds);
 * a tccutil reset naming the wrong app revokes another Synara's grants.
 */
export const ComputerSetupRequiredPayload = Schema.Struct({
  toolName: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  missing: Schema.Array(ComputerPermission).check(Schema.isMaxLength(8)),
  buildSignature: Schema.optional(ComputerBuildSignature),
  bundleId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
});
export type ComputerSetupRequiredPayload = typeof ComputerSetupRequiredPayload.Type;

export const ComputerAvailability = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("available"),
    backend: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  }),
  Schema.Struct({
    kind: Schema.Literal("unsupported-platform"),
    platform: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  }),
  /** Its own kind, not a backend-unavailable message: surfaces must act on it (name grants, offer the button), which a message string cannot. */
  Schema.Struct({
    kind: Schema.Literal("permission-required"),
    missing: Schema.Array(ComputerPermission).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH)),
    buildSignature: ComputerBuildSignature,
    bundleId: ComputerSetupRequiredPayload.fields.bundleId,
  }),
  Schema.Struct({
    kind: Schema.Literal("backend-unavailable"),
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH)),
  }),
]);
export type ComputerAvailability = typeof ComputerAvailability.Type;

export const ComputerHealthStatus = Schema.Literals(["connected", "reconnecting", "unavailable"]);
export type ComputerHealthStatus = typeof ComputerHealthStatus.Type;

export const ComputerHealthFailure = Schema.Struct({
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH)),
  at: IsoDateTime,
});
export type ComputerHealthFailure = typeof ComputerHealthFailure.Type;

export const ComputerHealth = Schema.Struct({
  status: ComputerHealthStatus,
  consecutiveFailures: NonNegativeInt,
  reconnects: NonNegativeInt,
  lastFailure: Schema.optional(ComputerHealthFailure),
  captureAvailable: Schema.Boolean,
  /**
   * True only on macOS releases where the helper cannot resolve the private SkyLight symbol
   * that routes a key event into an unfocused web view.
   */
  backgroundInputDegraded: Schema.optional(Schema.Boolean),
});
export type ComputerHealth = typeof ComputerHealth.Type;

export const ComputerCapabilities = Schema.Struct({
  windows: Schema.Boolean,
  windowBounds: Schema.Boolean,
  stacking: Schema.Boolean,
  capture: Schema.Boolean,
  input: Schema.Boolean,
  clipboard: Schema.Boolean,
  /** Split from raise: the macOS helper aims the keyboard at a window's process without changing the stacking order. */
  focus: Schema.Boolean,
  raise: Schema.Boolean,
  ghostCursor: Schema.Boolean,
  /** On a visible desktop the pane renders stills only: a second cursor on the human's own screen would fight theirs. */
  visibleDesktop: Schema.Boolean,
});
export type ComputerCapabilities = typeof ComputerCapabilities.Type;

export const ComputerRect = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  height: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type ComputerRect = typeof ComputerRect.Type;

export const ComputerPoint = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
});
export type ComputerPoint = typeof ComputerPoint.Type;

export const ComputerScreenSize = Schema.Struct({
  width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  scale: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
});
export type ComputerScreenSize = typeof ComputerScreenSize.Type;

const ObservedComputerSpaceId = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);

export const ComputerWindow = Schema.Struct({
  id: ComputerWindowId,
  title: Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  appName: Schema.optional(Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH))),
  pid: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  /** Callers must treat an absent rect as unknown, not as the origin: a Wayland client cannot ask where a window is. */
  bounds: Schema.optional(ComputerRect),
  focused: Schema.Boolean,
  keyboardFocused: Schema.optional(Schema.Boolean),
  /** Toolkits gate keyboard-shortcut dispatch on activation, so a hotkey sent to a non-active window may be silently dropped. */
  active: Schema.optional(Schema.Boolean),
  minimized: Schema.Boolean,
  visible: Schema.Boolean,
  spaceIds: Schema.optional(
    Schema.Array(ObservedComputerSpaceId).check(
      Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH),
    ),
  ),
  currentSpaceId: Schema.optional(ObservedComputerSpaceId),
  onCurrentSpace: Schema.optional(Schema.Boolean),
  stackingIndex: Schema.optional(NonNegativeInt),
  occludedBy: Schema.optional(
    Schema.Array(ComputerWindowId).check(Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH)),
  ),
});
export type ComputerWindow = typeof ComputerWindow.Type;

export const ComputerUiFrame = ComputerRect;
export type ComputerUiFrame = typeof ComputerUiFrame.Type;

export const ComputerUiPoint = ComputerPoint;
export type ComputerUiPoint = typeof ComputerUiPoint.Type;

const COMPUTER_NODE_PATH_MAX_DEPTH = 64;

export interface ComputerUiNode {
  readonly role: string;
  readonly label: string | null;
  readonly value: string | null;
  readonly description: string | null;
  readonly frame: ComputerUiFrame;
  readonly activationPoint: ComputerUiPoint | null;
  readonly onScreen: boolean;
  readonly windowId: ComputerWindowId | null;
  readonly nodePath?: readonly number[] | undefined;
  readonly accessibilityRoot?: "window" | "menu-bar" | "menu-bar-extra" | undefined;
  readonly editable?: boolean | undefined;
  /** Without it an agent reads a budget-truncated subtree as complete and concludes a control is absent. */
  readonly truncated?: boolean | undefined;
  readonly children: readonly ComputerUiNode[];
}

export const ComputerUiNode: Schema.Codec<ComputerUiNode> = Schema.Struct({
  role: Schema.String.check(Schema.isMaxLength(128)),
  label: Schema.NullOr(Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH))),
  value: Schema.NullOr(Schema.String.check(Schema.isMaxLength(COMPUTER_TEXT_MAX_LENGTH))),
  description: Schema.NullOr(Schema.String.check(Schema.isMaxLength(COMPUTER_TEXT_MAX_LENGTH))),
  frame: ComputerUiFrame,
  activationPoint: Schema.NullOr(ComputerUiPoint),
  onScreen: Schema.Boolean,
  windowId: Schema.NullOr(ComputerWindowId),
  accessibilityRoot: Schema.optional(Schema.Literals(["window", "menu-bar", "menu-bar-extra"])),
  nodePath: Schema.optional(
    Schema.Array(NonNegativeInt).check(Schema.isMaxLength(COMPUTER_NODE_PATH_MAX_DEPTH)),
  ),
  editable: Schema.optional(Schema.Boolean),
  truncated: Schema.optional(Schema.Boolean),
  children: Schema.Array(Schema.suspend((): Schema.Codec<ComputerUiNode> => ComputerUiNode)).check(
    Schema.isMaxLength(2_048),
  ),
});

export const ComputerScreenshot = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  sizeBytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 * 1024 * 1024 })),
  bytesBase64: TrimmedNonEmptyString.check(Schema.isMaxLength(88 * 1024 * 1024)),
  windowId: Schema.optional(ComputerWindowId),
  region: Schema.optional(ComputerRect),
  /** Screenshot pixels per desktop pixel, so `desktop = region.origin + pixel / scale`. */
  scale: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  capturedAt: IsoDateTime,
});
export type ComputerScreenshot = typeof ComputerScreenshot.Type;

export const ComputerInputPause = Schema.Struct({
  windowId: Schema.optional(ComputerWindowId),
  pid: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0x7fffffff }))),
  message: Schema.String.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH)),
});
export type ComputerInputPause = typeof ComputerInputPause.Type;

export const ComputerState = Schema.Struct({
  inputPause: Schema.optional(ComputerInputPause),
  previewNote: Schema.optional(
    Schema.String.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH)),
  ),
  accessibility: Schema.optional(
    Schema.Struct({
      status: Schema.Literals(["complete", "partial", "unavailable"]),
      unavailableWindowIds: Schema.Array(ComputerWindowId),
    }),
  ),
  computerId: ComputerId,
  windows: Schema.Array(ComputerWindow).check(Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH)),
  screenSize: ComputerScreenSize,
  availability: Schema.optional(ComputerAvailability),
  root: Schema.optional(ComputerUiNode),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(4 * 1024 * 1024))),
  screenshot: Schema.optional(ComputerScreenshot),
  capturedAt: IsoDateTime,
});
export type ComputerState = typeof ComputerState.Type;

export const ThreadComputerState = Schema.Struct({
  controlGeneration: Schema.optional(NonNegativeInt),
  threadId: ThreadId,
  version: NonNegativeInt,
  computerId: ComputerId,
  windows: Schema.Array(ComputerWindow).check(Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH)),
  screenSize: ComputerScreenSize,
  cursor: Schema.optional(ComputerPoint),
  agentActive: Schema.Boolean,
  activity: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  inputPause: Schema.optional(ComputerInputPause),
  controlOwnerThreadId: Schema.optional(ThreadId),
  controlOwnerLabel: Schema.optional(
    Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  ),
  /** The owning thread is not named: a thread's state goes to that thread's clients, and nothing crosses conversations. */
  controlledByOtherThread: Schema.Boolean,
  sharedPreviewUnavailable: Schema.optional(Schema.Boolean),
  availability: ComputerAvailability,
  /** Required: an absent health field would be indistinguishable from a healthy one. */
  health: ComputerHealth,
  capabilities: ComputerCapabilities,
  inputStopped: Schema.optional(Schema.Boolean),
  lastError: Schema.NullOr(Schema.String.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH))),
});
export type ThreadComputerState = typeof ThreadComputerState.Type;

export const ComputerGetStatusInput = Schema.Struct({});
export type ComputerGetStatusInput = typeof ComputerGetStatusInput.Type;

export const ComputerStatusResult = Schema.Struct({
  provisionable: Schema.optional(Schema.Boolean),
  computerId: ComputerId,
  availability: ComputerAvailability,
  health: ComputerHealth,
  capabilities: ComputerCapabilities,
  inputStopped: Schema.optional(Schema.Boolean),
});
export type ComputerStatusResult = typeof ComputerStatusResult.Type;

export const ComputerProvisionInput = Schema.Struct({});
export type ComputerProvisionInput = typeof ComputerProvisionInput.Type;

export const ComputerProvisionResult = Schema.Struct({
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_PROVISION_SUMMARY_MAX_LENGTH)),
  status: ComputerStatusResult,
});
export type ComputerProvisionResult = typeof ComputerProvisionResult.Type;

export const ComputerListWindowsInput = Schema.Struct({});
export type ComputerListWindowsInput = typeof ComputerListWindowsInput.Type;

export const ComputerListWindowsResult = Schema.Struct({
  computerId: ComputerId,
  windows: Schema.Array(ComputerWindow).check(Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH)),
  availability: ComputerAvailability,
});
export type ComputerListWindowsResult = typeof ComputerListWindowsResult.Type;

export const ComputerApp = Schema.Struct({
  pid: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  name: Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  bundleId: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  teamId: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  running: Schema.Boolean,
  active: Schema.Boolean,
  launchPath: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
  windowCount: Schema.optional(NonNegativeInt),
  lastUsed: Schema.optional(IsoDateTime),
});
export type ComputerApp = typeof ComputerApp.Type;

export const ComputerListAppsResult = Schema.Struct({
  computerId: ComputerId,
  apps: Schema.Array(ComputerApp).check(Schema.isMaxLength(COMPUTER_APP_LIST_MAX_LENGTH)),
  availability: ComputerAvailability,
});
export type ComputerListAppsResult = typeof ComputerListAppsResult.Type;

/** unknown is its own verdict, not unsatisfied: callers must branch on status, never infer a boolean from it. */
export const ComputerVerifyStateResult = Schema.Struct({
  status: Schema.Literals(["satisfied", "unsatisfied", "unknown"]),
  stable: Schema.Boolean,
  samples: NonNegativeInt,
  elapsedMs: NonNegativeInt,
  predicates: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(8)),
});
export type ComputerVerifyStateResult = typeof ComputerVerifyStateResult.Type;

/** The driver returns JPEG, not the PNG a ComputerScreenshot carries, so this is its own shape. */
export const ComputerZoomResult = Schema.Struct({
  mimeType: Schema.Literal("image/jpeg"),
  width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32_768 })),
  sizeBytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 * 1024 * 1024 })),
  bytesBase64: TrimmedNonEmptyString.check(Schema.isMaxLength(88 * 1024 * 1024)),
  windowId: Schema.optional(ComputerWindowId),
  capturedAt: IsoDateTime,
});
export type ComputerZoomResult = typeof ComputerZoomResult.Type;

/** The driver answers this read without a perception grant, so it carries only pid, name and bundle id. */
export const ComputerAccessibilityTreeApp = Schema.Struct({
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  name: Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  bundleId: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});
export type ComputerAccessibilityTreeApp = typeof ComputerAccessibilityTreeApp.Type;

export const ComputerAccessibilityTreeWindow = Schema.Struct({
  id: ComputerWindowId,
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  appName: Schema.optional(Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH))),
  title: Schema.String.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  bounds: Schema.optional(ComputerRect),
  onScreen: Schema.optional(Schema.Boolean),
  zIndex: Schema.optional(NonNegativeInt),
});
export type ComputerAccessibilityTreeWindow = typeof ComputerAccessibilityTreeWindow.Type;

export const ComputerAccessibilityTreeResult = Schema.Struct({
  computerId: ComputerId,
  apps: Schema.Array(ComputerAccessibilityTreeApp).check(
    Schema.isMaxLength(COMPUTER_APP_LIST_MAX_LENGTH),
  ),
  windows: Schema.Array(ComputerAccessibilityTreeWindow).check(
    Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH),
  ),
  windowId: Schema.optional(ComputerWindowId),
  truncated: Schema.Boolean,
  availability: ComputerAvailability,
});
export type ComputerAccessibilityTreeResult = typeof ComputerAccessibilityTreeResult.Type;

export const ComputerCursorPosition = Schema.Struct({
  computerId: ComputerId,
  x: Schema.Finite,
  y: Schema.Finite,
  capturedAt: IsoDateTime,
  availability: ComputerAvailability,
  windowId: Schema.optional(ComputerWindowId),
  insideWindow: Schema.optional(Schema.Boolean),
});
export type ComputerCursorPosition = typeof ComputerCursorPosition.Type;

export const ComputerGetStateInput = Schema.Struct({
  includeScreenshot: Schema.optional(Schema.Boolean),
  includeText: Schema.optional(Schema.Boolean),
  windowId: Schema.optional(ComputerWindowId),
  /** Without it the digest is capped at a fixed length and the control the caller wants may not fit. */
  labelContains: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  ),
});
export type ComputerGetStateInput = typeof ComputerGetStateInput.Type;

export const ComputerGetScreenSizeInput = Schema.Struct({});
export type ComputerGetScreenSizeInput = typeof ComputerGetScreenSizeInput.Type;

export const ComputerGetScreenSizeResult = Schema.Struct({
  computerId: ComputerId,
  screenSize: ComputerScreenSize,
  availability: ComputerAvailability,
});
export type ComputerGetScreenSizeResult = typeof ComputerGetScreenSizeResult.Type;

export const ComputerSetControlEnabledInput = Schema.Struct({
  threadId: ThreadId,
  enabled: Schema.Boolean,
});
export type ComputerSetControlEnabledInput = typeof ComputerSetControlEnabledInput.Type;
export const ComputerControlEnabledResult = Schema.Struct({
  enabled: Schema.Boolean,
  generation: Schema.optional(NonNegativeInt),
});
export type ComputerControlEnabledResult = typeof ComputerControlEnabledResult.Type;

export const ComputerThreadInput = Schema.Struct({ threadId: ThreadId });
export type ComputerThreadInput = typeof ComputerThreadInput.Type;

export const ComputerLaunchAppInput = Schema.Struct({
  app: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  arguments: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4_096))).check(Schema.isMaxLength(128)),
  ),
});
export type ComputerLaunchAppInput = typeof ComputerLaunchAppInput.Type;

export const ComputerLaunchAppResult = Schema.Struct({
  computerId: ComputerId,
  app: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  focusChangedDuringLaunch: Schema.optional(Schema.Boolean),
  pid: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0x7fffffff }))),
  visibleWindowObserved: Schema.optional(Schema.Literal(true)),
  windowStatus: Schema.optional(Schema.Literals(["ready", "no_usable_window", "not_checked"])),
  windowReason: Schema.optional(
    Schema.Literals(["no_window", "ambiguous", "off_space", "hidden", "input_unavailable"]),
  ),
  /** Reported back so a caller that passed a flatpak app id or a .desktop id learns what actually ran. */
  resolvedCommand: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
  window: Schema.NullOr(ComputerWindow),
});
export type ComputerLaunchAppResult = typeof ComputerLaunchAppResult.Type;

export const ComputerInputModifier = Schema.Literals(["ctrl", "alt", "shift", "meta"]);
export type ComputerInputModifier = typeof ComputerInputModifier.Type;

export const COMPUTER_MODIFIERS_MAX_ITEMS = 4;

/** Not expressible as a hotkey: computer_press_key presses and releases, so nothing is held when the click arrives. */
const ComputerHeldModifiers = Schema.optional(
  Schema.Array(ComputerInputModifier).check(Schema.isMaxLength(COMPUTER_MODIFIERS_MAX_ITEMS)),
);

const ComputerTargetFields = {
  x: Schema.optional(Schema.Finite),
  y: Schema.optional(Schema.Finite),
  label: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_LABEL_MAX_LENGTH)),
  ),
  role: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  windowId: Schema.optional(ComputerWindowId),
  ref: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /**
   * Occurrence index among controls sharing the resolved identity, in
   * accessibility-tree order — what makes a ref-targeted duplicate unique.
   * Derived from `ref` during argument resolution; a caller that sets it
   * directly asks for the Nth exact label match.
   */
  refOrdinal: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
} as const;

export const ComputerTarget = Schema.Struct(ComputerTargetFields);
export type ComputerTarget = typeof ComputerTarget.Type;

const ComputerModifiedTargetFields = {
  ...ComputerTargetFields,
  modifiers: ComputerHeldModifiers,
} as const;

export const ComputerClickInput = Schema.Struct(ComputerModifiedTargetFields);
export type ComputerClickInput = typeof ComputerClickInput.Type;
export const ComputerDoubleClickInput = Schema.Struct(ComputerModifiedTargetFields);
export type ComputerDoubleClickInput = typeof ComputerDoubleClickInput.Type;
export const ComputerTripleClickInput = Schema.Struct(ComputerModifiedTargetFields);
export type ComputerTripleClickInput = typeof ComputerTripleClickInput.Type;
export const ComputerRightClickInput = Schema.Struct(ComputerModifiedTargetFields);
export type ComputerRightClickInput = typeof ComputerRightClickInput.Type;
export const ComputerMoveCursorInput = ComputerTarget;
export type ComputerMoveCursorInput = typeof ComputerMoveCursorInput.Type;

export const ComputerActivateWindowInput = Schema.Struct({ windowId: ComputerWindowId });
export type ComputerActivateWindowInput = typeof ComputerActivateWindowInput.Type;

/** Bounded because the wait holds the turn and nothing can interrupt a sleep; ten seconds covers a window, menu or paint. */
export const COMPUTER_WAIT_MAX_MS = 10_000;

export const ComputerWaitInput = Schema.Struct({
  durationMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: COMPUTER_WAIT_MAX_MS })),
});
export type ComputerWaitInput = typeof ComputerWaitInput.Type;

export const ComputerDragInput = Schema.Struct({
  from: ComputerTarget,
  to: ComputerTarget,
  durationMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: COMPUTER_DRAG_MAX_DURATION_MS })),
  ),
});
export type ComputerDragInput = typeof ComputerDragInput.Type;

export const ComputerScrollInput = Schema.Struct({
  ...ComputerModifiedTargetFields,
  deltaX: Schema.Finite,
  deltaY: Schema.Finite,
});
export type ComputerScrollInput = typeof ComputerScrollInput.Type;

export const ComputerTypeTextInput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(COMPUTER_TEXT_MAX_LENGTH)),
});
export type ComputerTypeTextInput = typeof ComputerTypeTextInput.Type;

export const ComputerPressKeyInput = Schema.Struct({
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ComputerPressKeyInput = typeof ComputerPressKeyInput.Type;

export const ComputerHotkeyInput = Schema.Struct({
  keys: Schema.Array(
    TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_KEY_NAME_MAX_LENGTH)),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(COMPUTER_HOTKEY_MAX_KEYS)),
});
export type ComputerHotkeyInput = typeof ComputerHotkeyInput.Type;

export const ComputerSetValueInput = Schema.Struct({
  ...ComputerTargetFields,
  value: Schema.String.check(Schema.isMaxLength(COMPUTER_TEXT_MAX_LENGTH)),
});
export type ComputerSetValueInput = typeof ComputerSetValueInput.Type;

export const ComputerPerformActionInput = Schema.Struct({
  ...ComputerTargetFields,
  action: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPUTER_SEMANTIC_ACTION_MAX_LENGTH)),
});
export type ComputerPerformActionInput = typeof ComputerPerformActionInput.Type;

export const ComputerSelectTextInput = Schema.Struct({
  ...ComputerTargetFields,
  start: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: COMPUTER_SELECT_TEXT_RANGE_MAX }),
  ),
  length: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: COMPUTER_SELECT_TEXT_RANGE_MAX }),
  ),
});
export type ComputerSelectTextInput = typeof ComputerSelectTextInput.Type;

const COMPUTER_INPUT_COORDINATE_MAX = 32_767;
/** Anything past this is a runaway accumulator, not a gesture; forwarding it would spin the desktop through thousands of lines. */
export const COMPUTER_INPUT_SCROLL_LIMIT = 4_096;

/** Integers only: the pane resolves a pointer to one desktop pixel, and a fractional coordinate would round differently on each hop. */
const ComputerInputCoordinate = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: COMPUTER_INPUT_COORDINATE_MAX }),
);

const ComputerInputDelta = Schema.Finite.check(
  Schema.isBetween({ minimum: -COMPUTER_INPUT_SCROLL_LIMIT, maximum: COMPUTER_INPUT_SCROLL_LIMIT }),
);

export const ComputerInputButton = Schema.Literals(["left", "right"]);
export type ComputerInputButton = typeof ComputerInputButton.Type;

export const ComputerInputClickInput = Schema.Struct({
  x: ComputerInputCoordinate,
  y: ComputerInputCoordinate,
  button: Schema.optional(ComputerInputButton),
  /** Two single clicks cannot pair as a double click: each pays a browser round trip and a pointer glide. */
  clickCount: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }))),
});
export type ComputerInputClickInput = typeof ComputerInputClickInput.Type;

export const ComputerInputScrollInput = Schema.Struct({
  x: ComputerInputCoordinate,
  y: ComputerInputCoordinate,
  deltaX: ComputerInputDelta,
  deltaY: ComputerInputDelta,
});
export type ComputerInputScrollInput = typeof ComputerInputScrollInput.Type;

export const ComputerInputKeyInput = Schema.Struct({
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  modifiers: Schema.optional(Schema.Array(ComputerInputModifier).check(Schema.isMaxLength(4))),
});
export type ComputerInputKeyInput = typeof ComputerInputKeyInput.Type;

export const ComputerDeliveryVerification = Schema.Literals([
  "confirmed",
  "unconfirmed",
  "unverifiable",
]);
export type ComputerDeliveryVerification = typeof ComputerDeliveryVerification.Type;

export const ComputerActionResult = Schema.Struct({
  computerId: ComputerId,
  action: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  point: Schema.optional(ComputerPoint),
  clampedTo: Schema.optional(ComputerPoint),
  windowId: Schema.optional(ComputerWindowId),
  value: Schema.optional(Schema.String.check(Schema.isMaxLength(COMPUTER_TEXT_MAX_LENGTH))),
  scroll: Schema.optional(
    Schema.Struct({
      requested: Schema.Struct({ deltaX: Schema.Finite, deltaY: Schema.Finite }),
      injected: Schema.Struct({ deltaX: Schema.Finite, deltaY: Schema.Finite }),
      limitedTo: Schema.optional(Schema.Struct({ deltaX: Schema.Finite, deltaY: Schema.Finite })),
      traveledY: Schema.optional(Schema.Finite),
      gearing: Schema.optional(Schema.Finite),
      routes: Schema.optional(
        Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(4)),
      ),
    }),
  ),
  /**
   * unverifiable is the ordinary answer for most native controls; treating it as a failure
   * would force a screenshot after every keystroke.
   */
  delivery: Schema.optional(
    Schema.Struct({
      path: Schema.String.check(Schema.isMaxLength(COMPUTER_DELIVERY_PATH_MAX_LENGTH)),
      verified: ComputerDeliveryVerification,
      effect: Schema.optional(
        Schema.Literals(["not-dispatched", "dispatched-unknown", "verified"]),
      ),
    }),
  ),
});
export type ComputerActionResult = typeof ComputerActionResult.Type;

export const ComputerThreadStateEvent = Schema.Struct({
  type: Schema.Literal("computer.thread-state"),
  state: ThreadComputerState,
});
export type ComputerThreadStateEvent = typeof ComputerThreadStateEvent.Type;

export const ComputerWindowsChangedEvent = Schema.Struct({
  type: Schema.Literal("computer.windows-changed"),
  windows: Schema.Array(ComputerWindow).check(Schema.isMaxLength(COMPUTER_WINDOW_LIST_MAX_LENGTH)),
});
export type ComputerWindowsChangedEvent = typeof ComputerWindowsChangedEvent.Type;

export const ComputerActionEvent = Schema.Struct({
  windowId: Schema.optional(ComputerWindowId),
  delivery: ComputerActionResult.fields.delivery,
  type: Schema.Literal("computer.action"),
  action: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  ok: Schema.Boolean,
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(COMPUTER_MESSAGE_MAX_LENGTH))),
  threadId: Schema.optional(ThreadId),
});
export type ComputerActionEvent = typeof ComputerActionEvent.Type;

export const ComputerFrameEvent = Schema.Struct({
  type: Schema.Literal("computer.frame"),
  header: Schema.Struct({
    computerId: ComputerId,
    sequence: NonNegativeInt,
    timestampMs: Schema.Finite,
    keyframe: Schema.Boolean,
    codecConfig: Schema.Boolean,
  }),
});
export type ComputerFrameEvent = typeof ComputerFrameEvent.Type;

/** Carries the thread so whichever chat is visible cannot steal the pane, as in DeviceOpenPaneRequestedEvent. */
export const ComputerOpenPaneRequestedEvent = Schema.Struct({
  type: Schema.Literal("computer.open-pane-requested"),
  threadId: ThreadId,
});
export type ComputerOpenPaneRequestedEvent = typeof ComputerOpenPaneRequestedEvent.Type;

/** Host-wide: the press belongs to the person at the machine, and computer.thread-state does not exist until a pane opens. */
export const ComputerInputStoppedEvent = Schema.Struct({
  type: Schema.Literal("computer.input-stopped"),
  stopped: Schema.Boolean,
});
export type ComputerInputStoppedEvent = typeof ComputerInputStoppedEvent.Type;

export const ComputerEvent = Schema.Union([
  ComputerThreadStateEvent,
  ComputerWindowsChangedEvent,
  ComputerActionEvent,
  ComputerFrameEvent,
  ComputerOpenPaneRequestedEvent,
  ComputerInputStoppedEvent,
]);
export type ComputerEvent = typeof ComputerEvent.Type;

export const COMPUTER_FRAME_MAGIC = 0x5343;
export const COMPUTER_FRAME_VERSION = 1;
export const COMPUTER_FRAME_MAX_COMPUTER_ID_BYTES = 255;

export const ComputerFrameHeader = Schema.Struct({
  computerId: ComputerId,
  sequence: NonNegativeInt,
  timestampMs: Schema.Finite,
  keyframe: Schema.Boolean,
  codecConfig: Schema.Boolean,
});
export type ComputerFrameHeader = typeof ComputerFrameHeader.Type;

export const ComputerFrameDecodeErrorReason = Schema.Literals([
  "too-short",
  "bad-magic",
  "unsupported-version",
  "truncated-computer-id",
  "invalid-computer-id",
]);
export type ComputerFrameDecodeErrorReason = typeof ComputerFrameDecodeErrorReason.Type;
