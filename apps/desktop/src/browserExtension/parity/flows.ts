// FILE: browserExtension/parity/flows.ts
// Purpose: The five flows that must behave the same through both browser adapters,
//          written once as data: what the agent asks, what both adapters must
//          decide, which CDP methods the extension issues, and where the in-app
//          adapter is allowed to differ because its transport differs.
// Layer: Desktop browser extension relay (parity)

import type { BrowserToolName } from "@synara/contracts";

export type ParityOp =
  | "open"
  | "read"
  | "click"
  | "type"
  | "upload"
  | "network"
  | "handoff"
  | "screenshot";

export interface ParityStep {
  readonly op: ParityOp;
  /** What the step must do, in one line a reviewer can check against both adapters. */
  readonly intent: string;
  /** The in-app verb that means the same thing. */
  readonly inApp: BrowserToolName;
  /** The step is expected to be refused, with this outcome. */
  readonly denied?: "outside-workspace" | "handoff";
}

export interface ParityFlow {
  readonly name: "setup-pair" | "file-input-form" | "failing-request" | "ref-reuse" | "handoff";
  readonly steps: readonly ParityStep[];
  /** Extension CDP methods, in order, filtered to the ones this flow is about. */
  readonly cdp: readonly string[];
  /** Allowed differences: the same decision, reached differently. */
  readonly differences: readonly string[];
}

/**
 * The verbs each adapter drives. Both are the same operations; the extension
 * names one per call so the per-call policy sees a read and a click apart, while
 * the in-app adapter reaches most of them through `browser_run`.
 */
export const PARITY_OPS: Readonly<Record<ParityOp, BrowserToolName>> = {
  open: "browser_open",
  read: "browser_run",
  click: "browser_run",
  type: "browser_run",
  upload: "browser_upload",
  network: "browser_run",
  handoff: "browser_run",
  screenshot: "browser_screenshot",
};

export const PARITY_FLOWS: readonly ParityFlow[] = [
  {
    name: "setup-pair",
    steps: [
      { op: "open", intent: "open a browser-owned tab", inApp: "browser_open" },
      { op: "read", intent: "read the page it landed on", inApp: "browser_run" },
    ],
    cdp: ["Runtime.evaluate"],
    differences: [
      "The extension pairs a person's Chrome over a loopback socket; the in-app browser needs no pairing because the app owns the window.",
      "A fresh extension tab is created at its URL (`tabs.create` then attach), so it issues no `Page.navigate`; the in-app adapter navigates a window it already has.",
    ],
  },
  {
    name: "file-input-form",
    steps: [
      { op: "open", intent: "open the form", inApp: "browser_open" },
      { op: "type", intent: "fill a text field", inApp: "browser_run" },
      {
        op: "upload",
        intent: "attach a workspace file to the form",
        inApp: "browser_upload",
      },
      {
        op: "upload",
        intent: "attach a file from outside the workspace",
        inApp: "browser_upload",
        denied: "outside-workspace",
      },
      { op: "click", intent: "submit the form", inApp: "browser_run" },
    ],
    cdp: ["Input.insertText", "Page.setFileInputFiles", "Input.dispatchMouseEvent"],
    differences: [
      "The extension sends files to the person's own Chrome through the relay; the in-app browser stages a copy inside its own private runtime before the page sees it.",
      "A refused attach happens before any CDP call in both adapters; only the extension's refusal message names the thread workspace.",
    ],
  },
  {
    name: "failing-request",
    steps: [
      { op: "open", intent: "open a page whose API call fails", inApp: "browser_open" },
      { op: "click", intent: "trigger the failing request", inApp: "browser_run" },
      { op: "network", intent: "list the failing request", inApp: "browser_run" },
    ],
    cdp: ["Input.dispatchMouseEvent"],
    differences: [
      "The extension buffers redacted request summaries in the browser worker; the in-app adapter reads its own network observations inside the app.",
    ],
  },
  {
    name: "ref-reuse",
    steps: [
      { op: "open", intent: "open the form", inApp: "browser_open" },
      { op: "read", intent: "read it once", inApp: "browser_run" },
      { op: "read", intent: "read it again without losing the refs", inApp: "browser_run" },
      { op: "type", intent: "type into the ref read earlier", inApp: "browser_run" },
      { op: "click", intent: "click the ref read earlier", inApp: "browser_run" },
    ],
    cdp: ["Runtime.evaluate", "Input.insertText", "Input.dispatchMouseEvent"],
    differences: [
      "The extension keeps refs in a named isolated world for the life of one document; the in-app adapter resolves locators itself on every run.",
    ],
  },
  {
    name: "handoff",
    steps: [
      { op: "open", intent: "open a login page", inApp: "browser_open" },
      { op: "handoff", intent: "hand the tab to the person", inApp: "browser_run" },
      {
        op: "screenshot",
        intent: "capture while the person has the tab",
        inApp: "browser_screenshot",
        denied: "handoff",
      },
      {
        op: "network",
        intent: "read the request log while the person has the tab",
        inApp: "browser_run",
        denied: "handoff",
      },
    ],
    cdp: [],
    differences: [
      "The extension detaches its debugger so the person's own typing works; the in-app browser hands over a visible window it already owns.",
      "There is no in-app hand-off verb: its window is already the person's, so the equivalent step drives no adapter call at all.",
      "The refusal is identical: no page content leaves either adapter while the person has the tab.",
    ],
  },
];
