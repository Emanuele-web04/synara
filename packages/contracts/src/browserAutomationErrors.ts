import { Schema } from "effect";

import { BoundedUtf8String } from "./browserAutomationBounds";
import { BrowserOperationId, BrowserTabId } from "./browserAutomationIds";

export const BrowserErrorCode = Schema.Literals([
  "BrowserUnauthorized",
  "BrowserAuthorizationRequired",
  "BrowserAuthorizationDenied",
  "BrowserConduitAttachRejected",
  "BrowserConduitDisconnected",
  "BrowserTransportDisconnected",
  "BrowserProviderProcessMismatch",
  "BrowserTransportIsolationUnavailable",
  "BrowserHostUnavailable",
  "BrowserHiddenOpenWithoutTab",
  "BrowserRuntimeDisconnected",
  "BrowserRuntimeRestarted",
  "BrowserDesktopMismatch",
  "BrowserHomeAlreadyInUse",
  "BrowserGuestAttachRejected",
  "BrowserTabNotFound",
  "BrowserTabScopeViolation",
  "BrowserCapacityExceeded",
  "BrowserQueueFull",
  "BrowserTimeout",
  "BrowserCancelled",
  "BrowserInterruptedByHuman",
  "BrowserDebuggerConflict",
  "BrowserReconciliationRequired",
  "BrowserStaleReference",
  "BrowserWebMcpDiscoveryStale",
  "BrowserTargetNotFound",
  "BrowserTargetAmbiguous",
  "BrowserTargetNotVisible",
  "BrowserTargetNotEnabled",
  "BrowserTargetObscured",
  "BrowserTargetNotEditable",
  "BrowserInvalidLocator",
  "BrowserInputUnsupported",
  "BrowserInvalidArguments",
  "BrowserInvalidTimeout",
  "BrowserCredentialTargetRequired",
  "BrowserCredentialUseUnavailable",
  "BrowserNavigationBlocked",
  "BrowserNetworkBlocked",
  "BrowserNavigationFailed",
  "BrowserPopupBlocked",
  "BrowserPopupOpenerUnsupported",
  "BrowserDownloadApprovalRequired",
  "BrowserEvaluationFailed",
  "BrowserScriptApiUnavailable",
  "BrowserEvaluationResultTooLarge",
  "BrowserSnapshotTooLarge",
  "BrowserScreenshotTooLarge",
  "BrowserUploadPathOutsideWorkspace",
  "BrowserUploadWorkspaceUnavailable",
  "BrowserUploadFileUnsupported",
  "BrowserMalformedResponse",
  "BrowserSpoofedResponse",
  "BrowserRequestConflict",
  "BrowserAmbiguousResult",
  "BrowserMcpNameConflict",
  "BrowserProviderIsolationUnavailable",
]);

export type BrowserErrorCode = typeof BrowserErrorCode.Type;

const BrowserAutomationErrorPhase = Schema.Literals([
  "auth",
  "queue",
  "routing",
  "runtime",
  "navigation",
  "snapshot",
  "target",
  "input",
  "evaluate",
  "cleanup",
]);

export type BrowserAutomationErrorPhase = typeof BrowserAutomationErrorPhase.Type;

type BrowserFixedAutomationErrorCode =
  | "BrowserHiddenOpenWithoutTab"
  | "BrowserReconciliationRequired"
  | "BrowserWebMcpDiscoveryStale"
  | "BrowserTargetAmbiguous"
  | "BrowserTargetNotEnabled"
  | "BrowserTargetObscured"
  | "BrowserInputUnsupported"
  | "BrowserInvalidArguments"
  | "BrowserInvalidTimeout"
  | "BrowserScreenshotTooLarge"
  | "BrowserUploadPathOutsideWorkspace"
  | "BrowserUploadWorkspaceUnavailable"
  | "BrowserUploadFileUnsupported"
  | "BrowserAmbiguousResult";

interface BrowserFixedAutomationErrorInvariant {
  readonly retryable: boolean;
  readonly phase: BrowserAutomationErrorPhase;
  readonly effectMayHaveCommitted: boolean;
}

const fixedBrowserErrorInvariant = (
  retryable: boolean,
  phase: BrowserAutomationErrorPhase,
  effectMayHaveCommitted: boolean,
): BrowserFixedAutomationErrorInvariant =>
  Object.freeze({ retryable, phase, effectMayHaveCommitted });

export const BrowserAutomationErrorMessages = Object.freeze({
  BrowserUnauthorized: "Browser access is not authorized for this request.",
  BrowserAuthorizationRequired: "Browser authorization is required before this request can run.",
  BrowserAuthorizationDenied: "Browser authorization was denied.",
  BrowserConduitAttachRejected:
    "The browser conduit could not be attached to this provider session.",
  BrowserConduitDisconnected: "The browser conduit disconnected before a result was delivered.",
  BrowserTransportDisconnected: "The browser transport disconnected before a result was delivered.",
  BrowserProviderProcessMismatch:
    "The provider process does not match the authorized browser session.",
  BrowserTransportIsolationUnavailable: "The required isolated browser transport is unavailable.",
  BrowserHostUnavailable: "No browser host is available for this workspace.",
  BrowserHiddenOpenWithoutTab:
    "browser_open with show:false only reuses a tab already open in this thread, and none is open. No browser action ran; the integrated browser is still available. Call browser_open without show:false to open the first tab.",
  BrowserRuntimeDisconnected: "The browser runtime disconnected before a result was delivered.",
  BrowserRuntimeRestarted: "The browser runtime restarted before a result was delivered.",
  BrowserDesktopMismatch: "The browser desktop does not match this operation.",
  BrowserHomeAlreadyInUse: "The browser home is already in use by another desktop instance.",
  BrowserGuestAttachRejected:
    "The browser tab was created, but its isolated runtime could not be attached.",
  BrowserTabNotFound: "The requested browser tab was not found.",
  BrowserTabScopeViolation: "The requested browser tab is outside this thread's scope.",
  BrowserCapacityExceeded: "Browser capacity is currently exhausted.",
  BrowserQueueFull: "The browser operation queue is full.",
  BrowserTimeout: "The browser operation timed out before a confirmed result was available.",
  BrowserCancelled: "The browser operation was cancelled before a confirmed result was available.",
  BrowserInterruptedByHuman: "The browser operation was interrupted by human control.",
  BrowserDebuggerConflict: "The browser tab is currently controlled by another debugger.",
  BrowserReconciliationRequired:
    "The accepted browser routing inventory changed before the operation was admitted. Refresh browser tabs and retry.",
  BrowserStaleReference: "The snapshot reference is stale.",
  BrowserWebMcpDiscoveryStale:
    "The WebMCP discovery is stale. Discover the page's tools again before calling one.",
  BrowserTargetNotFound: "No browser element matched the locator.",
  BrowserTargetAmbiguous:
    "The locator matched more than one browser element. Use a unique locator.",
  BrowserTargetNotVisible: "The matched browser element is not visible.",
  BrowserTargetNotEnabled: "The matched browser element is disabled.",
  BrowserTargetObscured: "The matched browser element is covered by another page element.",
  BrowserTargetNotEditable: "The matched browser element is not editable.",
  BrowserInvalidLocator: "The browser locator is invalid.",
  BrowserInputUnsupported:
    "The requested browser input is unsupported. Use a supported browser action.",
  BrowserInvalidArguments:
    "The tool arguments do not match the published input schema. No browser action ran. Correct the argument names, types and bounds before retrying; this does not mean form filling is unsupported.",
  BrowserInvalidTimeout:
    "timeoutMs must be an integer from 100 to 30000 milliseconds. No browser action ran. Use timeoutMs: 30000 or omit it, and split longer workflows into smaller calls.",
  BrowserCredentialTargetRequired:
    "Saved login form detection could not select a target. Agent password filling and generation are unavailable. Ask the user to sign in manually or import a browser session through Saved logins. Never ask for passwords in chat.",
  BrowserCredentialUseUnavailable:
    "Saved logins are metadata-only for agents. Password filling, generation and changes are unavailable. Ask the user to sign in manually or import a browser session through Saved logins. Never ask for passwords in chat.",
  BrowserNavigationBlocked:
    "Browser navigation was rejected: browser tools accept only http/https URLs (localhost is allowed) or a resolvable annotationId. The user can open local HTML files from the integrated browser's address bar.",
  BrowserNetworkBlocked: "The browser network request was blocked by policy.",
  BrowserNavigationFailed: "Browser navigation failed before a confirmed result was available.",
  BrowserPopupBlocked: "The browser popup was blocked by policy.",
  BrowserPopupOpenerUnsupported: "The popup opener relationship is unsupported.",
  BrowserDownloadApprovalRequired: "The browser download requires explicit approval.",
  BrowserEvaluationFailed:
    "Browser evaluation failed before a confirmed result was available. Inspect the current page and isolate the failing operation in a focused call; do not repeat unchanged calls. This error does not establish that input or sign-in buttons are blocked.",
  BrowserScriptApiUnavailable:
    "The script used an unavailable browser API/global. Use page.getByRole(...), page.getByLabel(...), page.url(), and page.evaluate(() => ...) for document/window access. Use global snapshot(), not page.snapshot(). Wait with locator.waitFor, page.waitForURL, page.waitForFunction or page.waitForTimeout(ms); setTimeout and bare waitForTimeout are unavailable. Earlier actions may have completed; inspect their result before correcting the script. This is not a password-access error.",
  BrowserEvaluationResultTooLarge: "The browser evaluation result exceeds the safe response limit.",
  BrowserSnapshotTooLarge: "The browser snapshot exceeds the safe response limit.",
  BrowserScreenshotTooLarge: "The browser screenshot exceeds the safe response limit.",
  BrowserUploadPathOutsideWorkspace:
    "The requested upload file resolves outside the active workspace.",
  BrowserUploadWorkspaceUnavailable: "No canonical workspace is available for browser file upload.",
  BrowserUploadFileUnsupported:
    "The requested upload path is not a supported regular workspace file.",
  BrowserMalformedResponse: "Browser automation failed due to an internal error.",
  BrowserSpoofedResponse: "The browser runtime returned a response with invalid correlation.",
  BrowserRequestConflict:
    "The idempotency key is already associated with a different browser request.",
  BrowserAmbiguousResult:
    "A prior browser action may have completed, but its result is no longer available. Observe with browser_tabs or browser_snapshot before deciding on a new intention and idempotency key.",
  BrowserMcpNameConflict: "A browser tool name conflicts with another provider tool.",
  BrowserProviderIsolationUnavailable:
    "The provider cannot satisfy browser isolation requirements.",
} as const satisfies Record<BrowserErrorCode, string>);

export const BrowserFixedAutomationErrorInvariants = Object.freeze({
  BrowserHiddenOpenWithoutTab: fixedBrowserErrorInvariant(false, "input", false),
  BrowserReconciliationRequired: fixedBrowserErrorInvariant(true, "routing", false),
  BrowserWebMcpDiscoveryStale: fixedBrowserErrorInvariant(true, "input", false),
  BrowserTargetAmbiguous: fixedBrowserErrorInvariant(false, "target", false),
  BrowserTargetNotEnabled: fixedBrowserErrorInvariant(false, "target", false),
  BrowserTargetObscured: fixedBrowserErrorInvariant(true, "target", false),
  BrowserInputUnsupported: fixedBrowserErrorInvariant(false, "input", false),
  BrowserInvalidArguments: fixedBrowserErrorInvariant(false, "input", false),
  BrowserInvalidTimeout: fixedBrowserErrorInvariant(false, "input", false),
  BrowserScreenshotTooLarge: fixedBrowserErrorInvariant(false, "snapshot", false),
  BrowserUploadPathOutsideWorkspace: fixedBrowserErrorInvariant(false, "input", false),
  BrowserUploadWorkspaceUnavailable: fixedBrowserErrorInvariant(false, "input", false),
  BrowserUploadFileUnsupported: fixedBrowserErrorInvariant(false, "input", false),
  BrowserAmbiguousResult: fixedBrowserErrorInvariant(false, "runtime", true),
} as const satisfies Record<BrowserFixedAutomationErrorCode, BrowserFixedAutomationErrorInvariant>);

const getFixedBrowserErrorInvariant = (
  code: BrowserErrorCode,
): BrowserFixedAutomationErrorInvariant | undefined =>
  BrowserFixedAutomationErrorInvariants[code as BrowserFixedAutomationErrorCode];

/** Codes whose host may attach a sanitized `cause` describing the script failure. */
export const BrowserAutomationErrorCauseCodes: ReadonlySet<BrowserErrorCode> = new Set([
  "BrowserEvaluationFailed",
  "BrowserScriptApiUnavailable",
]);

export const BROWSER_AUTOMATION_ERROR_CAUSE_MESSAGE_MAX_BYTES = 320;

/**
 * Host-classified detail for a failed browser script. Built only from fixed
 * templates and allowlisted error shapes, never from page-controlled text.
 */
export const BrowserAutomationErrorCause = Schema.Struct({
  name: Schema.optional(
    Schema.Literals([
      "Error",
      "TypeError",
      "RangeError",
      "ReferenceError",
      "SyntaxError",
      "EvalError",
      "URIError",
      "TimeoutError",
    ]),
  ),
  api: Schema.optional(
    BoundedUtf8String(64, 1).check(Schema.isPattern(/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/)),
  ),
  message: BoundedUtf8String(BROWSER_AUTOMATION_ERROR_CAUSE_MESSAGE_MAX_BYTES, 1),
});

export type BrowserAutomationErrorCause = typeof BrowserAutomationErrorCause.Type;

const BrowserAutomationErrorFields = Schema.Struct({
  code: BrowserErrorCode,
  message: BoundedUtf8String(512, 1),
  retryable: Schema.Boolean,
  phase: BrowserAutomationErrorPhase,
  operationId: Schema.optional(BrowserOperationId),
  tabId: Schema.optional(BrowserTabId),
  effectMayHaveCommitted: Schema.Boolean,
  cause: Schema.optional(BrowserAutomationErrorCause),
});

export const BrowserAutomationError = BrowserAutomationErrorFields.check(
  Schema.makeFilter((error: typeof BrowserAutomationErrorFields.Type) => {
    const fixedInvariant = getFixedBrowserErrorInvariant(error.code);
    return (
      error.message === BrowserAutomationErrorMessages[error.code] &&
      (error.cause === undefined || BrowserAutomationErrorCauseCodes.has(error.code)) &&
      (fixedInvariant === undefined ||
        (error.retryable === fixedInvariant.retryable &&
          error.phase === fixedInvariant.phase &&
          error.effectMayHaveCommitted === fixedInvariant.effectMayHaveCommitted))
    );
  }),
);

export const BrowserMcpToolErrorEnvelope = Schema.Struct({
  type: Schema.Literal("synara_browser_error"),
  version: Schema.Literal(1),
  error: BrowserAutomationError,
});

export type BrowserAutomationError = typeof BrowserAutomationError.Type;
export type BrowserMcpToolErrorEnvelope = typeof BrowserMcpToolErrorEnvelope.Type;

export interface BrowserAutomationErrorCorrelation {
  readonly operationId?: BrowserOperationId;
  readonly tabId?: BrowserTabId;
}

type BrowserContextualAutomationErrorCode = Exclude<
  BrowserErrorCode,
  BrowserFixedAutomationErrorCode
>;

type BrowserFixedAutomationErrorInput = BrowserAutomationErrorCorrelation & {
  readonly code: BrowserFixedAutomationErrorCode;
};

type BrowserContextualAutomationErrorInput = BrowserAutomationErrorCorrelation & {
  readonly code: BrowserContextualAutomationErrorCode;
  readonly retryable: boolean;
  readonly phase: BrowserAutomationErrorPhase;
  readonly effectMayHaveCommitted: boolean;
  /** Accepted only for BrowserAutomationErrorCauseCodes. */
  readonly cause?: BrowserAutomationErrorCause;
};

export type BrowserAutomationErrorInput =
  | BrowserFixedAutomationErrorInput
  | BrowserContextualAutomationErrorInput;
