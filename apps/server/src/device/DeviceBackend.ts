import type {
  DeviceAvailability,
  DeviceGeometry,
  DeviceDescribeUiResult,
  DeviceDescriptor,
  DeviceHardwareButton,
  DeviceInstallAppResult,
  DeviceKeyModifier,
  DeviceLaunchAppResult,
  DevicePlatform,
  DeviceScreenshotResult,
  DeviceStartRecordingResult,
  DeviceStopRecordingResult,
} from "@synara/contracts";
import { DEVICE_MESSAGE_MAX_LENGTH } from "@synara/contracts";

export interface DeviceStreamFrame {
  readonly sequence: number;
  readonly timestampMs: number;
  readonly keyframe: boolean;
  readonly codecConfig: boolean;
  readonly data: Uint8Array;
  readonly encodedEnvelope?: Uint8Array;
}

export type DeviceFrameListener = (frame: DeviceStreamFrame) => void;

export function fitDeviceMessage(message: string): string {
  if (message.length <= DEVICE_MESSAGE_MAX_LENGTH) return message;
  const separator = "\n…\n";
  const keep = DEVICE_MESSAGE_MAX_LENGTH - separator.length;
  const head = Math.ceil(keep / 2);
  return `${message.slice(0, head)}${separator}${message.slice(message.length - (keep - head))}`;
}

export class DeviceBackendError extends Error {
  readonly retryable: boolean;

  constructor(
    message: string,
    options?: { readonly retryable?: boolean; readonly cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "DeviceBackendError";
    this.retryable = options?.retryable ?? false;
  }
}

export interface DeviceListOptions {
  readonly includeShutdown?: boolean;
}

export type DeviceTouchEdge = "top" | "left" | "bottom" | "right";

export type DeviceTouchPhase = "down" | "move" | "up";

export interface DeviceInputOptions {
  readonly signal?: AbortSignal;
}

export interface DeviceTapOptions extends DeviceInputOptions {
  readonly holdMs?: number;
}

export interface DeviceSwipeGesture {
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly durationMs: number;
  readonly edge?: DeviceTouchEdge | undefined;
}

export type DeviceScreenshotCapture = DeviceScreenshotResult & {
  readonly proofBytesBase64?: string;
};

export interface DeviceTypeTextOutcome {
  readonly skipped: number;
}

export interface DeviceLaunchOptions {
  readonly terminateExisting?: boolean | undefined;
  readonly environment?: Readonly<Record<string, string>> | undefined;
}

export type DeviceConfiguration =
  | { readonly kind: "appearance"; readonly appearance: "light" | "dark" }
  | { readonly kind: "content-size"; readonly category: string }
  | { readonly kind: "location"; readonly latitude: number; readonly longitude: number }
  | { readonly kind: "location-clear" }
  | {
      readonly kind: "privacy";
      readonly action: "grant" | "revoke" | "reset";
      readonly service: string;
      readonly bundleId?: string | undefined;
    };

export interface DeviceLogQuery {
  readonly bundleId: string;
  readonly sinceSeconds: number;
  readonly level: "error" | "default" | "info" | "debug";
  readonly contains?: string | undefined;
  readonly limit: number;
}

export interface DeviceCrashReport {
  readonly path: string;
  readonly capturedAt: string;
  readonly exception: string | null;
  readonly reason: string | null;
}

export interface DeviceLogResult {
  readonly bundleId: string;
  readonly process: string | null;
  readonly log: readonly string[];
  readonly console: readonly string[];
  readonly consoleUnavailableReason?: string;
  readonly crashes: readonly DeviceCrashReport[];
  readonly omitted: number;
}

export interface DeviceKeyEvent {
  readonly keyCode: number;
  readonly modifiers: readonly DeviceKeyModifier[];
  readonly direction: "down" | "up";
}

export interface DeviceBackend {
  readonly platform: DevicePlatform;

  availability(): Promise<DeviceAvailability>;

  listDevices(options?: DeviceListOptions): Promise<readonly DeviceDescriptor[]>;

  boot(udid: string): Promise<DeviceDescriptor>;
  shutdown(udid: string): Promise<void>;

  install(udid: string, appPath: string): Promise<DeviceInstallAppResult>;
  launch(
    udid: string,
    bundleId: string,
    launchArguments?: readonly string[],
    options?: DeviceLaunchOptions,
  ): Promise<DeviceLaunchAppResult>;
  openUrl(udid: string, url: string): Promise<void>;

  tap(udid: string, x: number, y: number, options?: DeviceTapOptions): Promise<void>;
  touch?(
    udid: string,
    phase: DeviceTouchPhase,
    x: number,
    y: number,
    options?: DeviceInputOptions,
  ): Promise<void>;
  swipe(udid: string, gesture: DeviceSwipeGesture, options?: DeviceInputOptions): Promise<void>;
  /** HID keys cover printable ASCII only and follow the guest's keyboard layout; use setFocusedValue for exact text. */
  typeText(
    udid: string,
    text: string,
    options?: DeviceInputOptions,
  ): Promise<DeviceTypeTextOutcome>;
  setFocusedValue(udid: string, value: string, options?: DeviceInputOptions): Promise<void>;
  usesUsKeyboardLayout(udid: string): Promise<boolean>;
  keyEvent(udid: string, event: DeviceKeyEvent, options?: DeviceInputOptions): Promise<void>;
  pressButton(
    udid: string,
    button: DeviceHardwareButton,
    options?: DeviceInputOptions,
  ): Promise<void>;

  screenshot(
    udid: string,
    options?: {
      readonly save?: boolean;
      readonly maxInlineBytes?: number;
      readonly resolution?: "pixels" | "points";
      readonly proof?: boolean;
    },
  ): Promise<DeviceScreenshotCapture>;
  startRecording(udid: string): Promise<DeviceStartRecordingResult>;
  stopRecording(udid: string): Promise<DeviceStopRecordingResult>;
  describeUi(udid: string): Promise<DeviceDescribeUiResult>;

  configure(udid: string, configuration: DeviceConfiguration): Promise<void>;
  readLogs(udid: string, query: DeviceLogQuery): Promise<DeviceLogResult>;

  geometry(udid: string): DeviceGeometry | null;

  attachStream(udid: string, onFrame: DeviceFrameListener): Promise<void>;
  detachStream(udid: string): Promise<void>;
  requestKeyframe?(udid: string): Promise<void>;

  onStreamInterrupted?(listener: (udid: string, reason: string) => void): () => void;

  dispose(): Promise<void>;
}
