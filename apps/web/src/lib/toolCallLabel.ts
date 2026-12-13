// FILE: toolCallLabel.ts
// Purpose: Normalizes generic tool-call titles and humanizes command executions for timeline rows.
// Layer: UI utility
// Exports: deriveReadableToolTitle, deriveReadableCommandDisplay, deriveFriendlyCommandTarget, command icon classifiers, deriveInlineCommandCall, deriveLiteralCommand, deriveCommandReadTargets, normalizeCompactToolLabel, isGenericToolTitle, extractWebFetchUrl
// Depends on: @synara/contracts tool lifecycle item types

import type { ToolLifecycleItemType } from "@synara/contracts";
import { t } from "~/i18n";
import { BROWSER_TOOL_TITLES } from "@synara/shared/browserAutomationPresentation";
import {
  COMPUTER_TOOL_TITLE_KEYS,
  computerToolName,
  type ComputerToolName,
} from "./computerToolPresentation";
import { basenameOfPath } from "../file-icons";
import { extractToolArgumentField } from "./toolArgumentSummary";

export function normalizeCompactToolLabel(value: string): string {
  return value
    .trimEnd()
    .replace(/\s(?:complete|completed|done|finished|success|succeeded|started|running)$/i, "")
    .trim();
}

// Canonical form for comparing tool display strings (heading vs preview vs
// label): ignores case, whitespace runs, and trailing status words so dedup
// decisions behave identically in the work-log builder and the timeline rows.
export function normalizeToolTextForComparison(value: string | undefined): string {
  return normalizeCompactToolLabel(value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// Web-fetch tool calls (e.g. Claude's `WebFetch`) arrive as generic dynamic tool
// calls whose detail is the raw `ToolName: {json}` argument summary. Recognizing
// them lets the timeline surface the target site (favicon + URL) instead of the
// raw JSON arguments.
const WEB_FETCH_TOOL_NAMES = new Set(["webfetch", "fetch", "urlfetch", "fetchurl", "httpfetch"]);

function isWebFetchToolName(toolName: string | null | undefined): boolean {
  if (!toolName) {
    return false;
  }
  const normalized = toolName.toLowerCase().replace(/[^a-z]/g, "");
  if (WEB_FETCH_TOOL_NAMES.has(normalized)) {
    return true;
  }
  return (
    normalized.includes("fetch") &&
    (normalized.includes("web") || normalized.includes("url") || normalized.includes("http"))
  );
}

// Pulls the first http(s) URL out of a web-fetch tool call's argument summary.
// Prefers the JSON `url`/`uri` field (the actual shape) and falls back to a bare
// URL token so a slightly different summary still resolves. Returns null for
// non-fetch tools or when no usable URL is present, so callers fall back to the
// generic tool-call rendering.
export function extractWebFetchUrl(input: {
  readonly toolName?: string | null | undefined;
  readonly detail?: string | null | undefined;
}): string | null {
  if (!isWebFetchToolName(input.toolName)) {
    return null;
  }
  const detail = input.detail;
  if (!detail) {
    return null;
  }
  const candidate =
    extractToolArgumentField(detail, ["url", "uri"]) ??
    /https?:\/\/[^\s"'<>)\]}]+/i.exec(detail)?.[0]?.replace(/[.,;:!?]+$/, "");
  if (candidate && /^https?:\/\//i.test(candidate)) {
    return candidate;
  }
  return null;
}

// Turns internal MCP identifiers into readable inline labels for timeline rows.
function humanizeMcpToolIdentifier(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("mcp__")) {
    return null;
  }

  const [, server, tool, ...rest] = trimmed.split("__");
  const normalizedServer = humanizeMcpToken(server);
  const normalizedTool = [tool, ...rest]
    .map((part) => humanizeMcpToken(part))
    .filter((part) => part.length > 0)
    .join(" ");

  if (!normalizedServer || !normalizedTool) {
    return null;
  }
  return `${normalizedServer}: ${normalizedTool}`;
}

function humanizeMcpServerTool(server: string, tool: string): string | null {
  const normalizedServer = humanizeMcpToken(server);
  const normalizedTool = humanizeMcpToken(tool);
  if (!normalizedServer || !normalizedTool) {
    return null;
  }
  return `${normalizedServer}: ${normalizedTool}`;
}

/**
 * Splits an MCP tool identifier into its server and tool halves.
 *
 * Claude names tools `mcp__<server>__<tool>`; Code Mode metadata names them
 * `<server>.<tool>` (for example `searxng.web_url_read`). Paths and URLs are
 * rejected so a filesystem path can never be misread as a server call.
 */
export function parseMcpToolPair(
  value: string,
): { readonly server: string; readonly tool: string } | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("://")) {
    return null;
  }
  if (trimmed.startsWith("mcp__")) {
    const [, server, tool, ...rest] = trimmed.split("__");
    if (!server || !tool) {
      return null;
    }
    return { server, tool: [tool, ...rest].join("__") };
  }
  const separator = trimmed.indexOf(".");
  if (separator <= 0 || separator === trimmed.length - 1) {
    return null;
  }
  return { server: trimmed.slice(0, separator), tool: trimmed.slice(separator + 1) };
}

/** Humanized `server: tool` label for an MCP tool identifier, or null. */
export function humanizeMcpToolPair(value: string): string | null {
  const pair = parseMcpToolPair(value);
  return pair ? humanizeMcpServerTool(pair.server, pair.tool) : null;
}

const CODE_MODE_TOOL_NAMES = new Set(["execute", "executecode", "codemode", "codemodeexecute"]);

/** Whether a provider tool name is a Code Mode script wrapper such as `execute`. */
export function isCodeModeToolName(value: string | null | undefined): boolean {
  return CODE_MODE_TOOL_NAMES.has(value?.toLowerCase().replace(/[^a-z]/g, "") ?? "");
}

export interface ReadableToolTitleInput {
  readonly title?: string | null;
  readonly fallbackLabel: string;
  readonly itemType?: ToolLifecycleItemType | undefined;
  readonly requestKind?:
    | "command"
    | "file-read"
    | "file-change"
    | "permissions"
    | "tool"
    | undefined;
  readonly command?: string | null;
  readonly payload?: Record<string, unknown> | null;
  readonly isRunning?: boolean;
}

interface SynaraMcpToolSourcePresentation {
  readonly running: string;
  readonly completed: string;
  readonly failed: string;
}

type SynaraMcpToolPresentation = Readonly<Record<SynaraMcpToolStatus, string>>;

// Historical messages still contain retired tools; presentation does not expose them to agents.
const BROWSER_HISTORY_TITLES = {
  ...BROWSER_TOOL_TITLES,
  browser_snapshot: "Snapshot browser page",
  browser_webmcp_tools: "Discover page WebMCP tools",
  browser_webmcp_call: "Call page WebMCP tool",
  browser_click: "Click browser target",
  browser_hover: "Hover browser target",
  browser_drag: "Drag between browser targets",
  browser_type: "Type into browser target",
  browser_select: "Select browser options",
  browser_press: "Press browser keys",
  browser_scroll: "Scroll browser page",
  browser_wait: "Wait for browser condition",
  browser_evaluate: "Evaluate browser expression",
} as const;
type BrowserHistoryToolName = keyof typeof BROWSER_HISTORY_TITLES;
type SynaraBrowserToolName = `synara_${BrowserHistoryToolName}`;
const BROWSER_HISTORY_TOOL_NAMES = Object.keys(BROWSER_HISTORY_TITLES) as BrowserHistoryToolName[];
const BROWSER_TOOL_NAME_SET = new Set<string>(BROWSER_HISTORY_TOOL_NAMES);

const SYNARA_BROWSER_TOOL_PRESENTATIONS = Object.fromEntries(
  BROWSER_HISTORY_TOOL_NAMES.map((toolName) => {
    const title = BROWSER_HISTORY_TITLES[toolName];
    return [`synara_${toolName}`, { running: title, completed: title, failed: title }];
  }),
) as Record<SynaraBrowserToolName, SynaraMcpToolSourcePresentation>;

/**
 * The desktop tools, spoken. Every browser tool had a curated presentation and
 * every computer tool had none, so the most consequential rows in the
 * transcript — an agent moving a pointer on the user's own machine — fell
 * through to the invented "Synara is handling computer click" fallback.
 *
 * The wording deliberately keeps the machine in the sentence ("this computer's
 * desktop") rather than saying "the desktop", because on the backends that
 * matter it is the user's own.
 */
const SYNARA_COMPUTER_TOOL_PRESENTATIONS = {
  synara_computer_screenshot: presentComputerTool("taking a screenshot", "took a screenshot"),
  synara_computer_get_state: presentComputerTool("reading the screen", "read the screen"),
  synara_computer_get_screen_size: presentComputerTool(
    "measuring the screen",
    "measured the screen",
  ),
  synara_computer_list_windows: presentComputerTool("listing windows", "listed the windows"),
  synara_computer_list_apps: presentComputerTool("listing apps", "listed the apps"),
  synara_computer_verify_state: presentComputerTool(
    "checking desktop state",
    "checked desktop state",
  ),
  synara_computer_zoom: presentComputerTool("zooming into a window", "zoomed into a window"),
  synara_computer_get_accessibility_tree: presentComputerTool(
    "listing apps and windows",
    "listed apps and windows",
  ),
  synara_computer_get_cursor_position: presentComputerTool(
    "reading the cursor position",
    "read the cursor position",
  ),
  synara_computer_help: presentComputerTool(
    "reading the Computer playbook",
    "read the Computer playbook",
  ),
  synara_computer_click: presentComputerTool("clicking the desktop", "clicked the desktop"),
  synara_computer_move_cursor: presentComputerTool("moving the cursor", "moved the cursor"),
  synara_computer_drag: presentComputerTool("dragging on the desktop", "dragged on the desktop"),
  synara_computer_scroll: presentComputerTool("scrolling the desktop", "scrolled the desktop"),
  synara_computer_type_text: presentComputerTool("typing on the desktop", "typed on the desktop"),
  synara_computer_press_key: presentComputerTool("pressing a key", "pressed a key"),
  synara_computer_set_value: presentComputerTool("setting a field", "set a field"),
  synara_computer_select_text: presentComputerTool("selecting text", "selected text"),
  synara_computer_perform_action: presentComputerTool(
    "activating a control",
    "activated a control",
  ),
  synara_computer_launch_app: presentComputerTool("opening an app", "opened an app"),
  synara_computer_activate_window: presentComputerTool("activating a window", "activated a window"),
  synara_computer_set_window_frame: presentComputerTool(
    "moving or resizing a window",
    "moved or resized a window",
  ),
  synara_computer_invoke_menu: presentComputerTool("invoking a menu item", "invoked a menu item"),
  synara_computer_kill_app: presentComputerTool("force-quitting an app", "force-quit an app"),
  synara_computer_set_window_minimized: presentComputerTool(
    "changing a window's visibility",
    "changed a window's visibility",
  ),
  synara_computer_set_app_visibility: presentComputerTool(
    "changing an app's visibility",
    "changed an app's visibility",
  ),
  synara_computer_wait: presentComputerTool("waiting for the desktop", "waited for the desktop"),
  synara_computer_read_clipboard: presentComputerTool(
    "reading the clipboard",
    "read the clipboard",
  ),
  synara_computer_write_clipboard: presentComputerTool(
    "writing to the clipboard",
    "wrote to the clipboard",
  ),
  synara_computer_paste: presentComputerTool("pasting text", "pasted text"),
  synara_computer_run: presentComputerTool("running a desktop sequence", "ran a desktop sequence"),
  synara_computer_inspect: presentComputerTool("inspecting the computer", "inspected the computer"),
  synara_computer_spaces: presentComputerTool(
    "inspecting desktop Spaces",
    "inspected desktop Spaces",
  ),
  synara_computer_browser_state: presentComputerTool(
    "reading the browser page",
    "read the browser page",
  ),
  synara_computer_browser_prepare: presentComputerTool("preparing a browser", "prepared a browser"),
  synara_computer_browser_navigate: presentComputerTool(
    "opening a browser page",
    "opened a browser page",
  ),
  synara_computer_browser_click: presentComputerTool(
    "clicking in the browser",
    "clicked in the browser",
  ),
  synara_computer_browser_type: presentComputerTool(
    "typing in a browser field",
    "typed in a browser field",
  ),
  synara_computer_browser_dialog: presentComputerTool(
    "handling a browser dialog",
    "handled a browser dialog",
  ),
  synara_computer_browser_upload: presentComputerTool(
    "attaching files in the browser",
    "attached files in the browser",
  ),
  synara_computer_browser_download: presentComputerTool("downloading a file", "downloaded a file"),
  synara_computer_browser_pointer: presentComputerTool(
    "using the pointer in the browser",
    "used the pointer in the browser",
  ),
  synara_computer_browser_press: presentComputerTool(
    "pressing Enter in the browser",
    "pressed Enter in the browser",
  ),
} as const satisfies Record<`synara_${ComputerToolName}`, SynaraMcpToolSourcePresentation>;

function presentComputerTool(present: string, past: string): SynaraMcpToolSourcePresentation {
  return {
    running: `Synara is ${present}`,
    completed: `Synara ${past}`,
    failed: `Synara couldn't finish ${present}`,
  };
}

const SYNARA_MCP_TOOL_PRESENTATIONS = {
  synara_context: {
    running: "Synara is checking its context",
    completed: "Synara checked its context",
    failed: "Synara couldn't check its context",
  },
  synara_capabilities: {
    running: "Synara is checking available agents",
    completed: "Synara checked available agents",
    failed: "Synara couldn't check available agents",
  },
  synara_overview: {
    running: "Synara is gathering an overview",
    completed: "Synara gathered an overview",
    failed: "Synara couldn't gather an overview",
  },
  synara_list_allowed_projects: {
    running: "Synara is listing allowed projects",
    completed: "Synara listed allowed projects",
    failed: "Synara couldn't list allowed projects",
  },
  synara_create_task: {
    running: "Synara is creating a task",
    completed: "Synara created a task",
    failed: "Synara couldn't create a task",
  },
  synara_wait_for_task: {
    running: "Synara is waiting for a task",
    completed: "Synara finished waiting for a task",
    failed: "Synara couldn't wait for a task",
  },
  synara_read_task: {
    running: "Synara is reading a task",
    completed: "Synara read a task",
    failed: "Synara couldn't read a task",
  },
  synara_list_projects: {
    running: "Synara is listing projects",
    completed: "Synara listed projects",
    failed: "Synara couldn't list projects",
  },
  synara_list_threads: {
    running: "Synara is listing threads",
    completed: "Synara listed threads",
    failed: "Synara couldn't list threads",
  },
  synara_read_thread: {
    running: "Synara is reading a thread",
    completed: "Synara read a thread",
    failed: "Synara couldn't read a thread",
  },
  synara_read_thread_activity: {
    running: "Synara is reading thread activity",
    completed: "Synara read thread activity",
    failed: "Synara couldn't read thread activity",
  },
  synara_read_thread_events: {
    running: "Synara is reading thread events",
    completed: "Synara read thread events",
    failed: "Synara couldn't read thread events",
  },
  synara_read_thread_runtime_events: {
    running: "Synara is reading thread runtime events",
    completed: "Synara read thread runtime events",
    failed: "Synara couldn't read thread runtime events",
  },
  synara_diagnose_thread: {
    running: "Synara is diagnosing a thread",
    completed: "Synara diagnosed a thread",
    failed: "Synara couldn't diagnose a thread",
  },
  synara_create_thread: {
    running: "Synara is creating a thread",
    completed: "Synara created a thread",
    failed: "Synara couldn't create a thread",
  },
  synara_create_threads: {
    running: "Synara is creating threads",
    completed: "Synara created threads",
    failed: "Synara couldn't create threads",
  },
  synara_wait_for_threads: {
    running: "Synara is waiting for threads",
    completed: "Synara finished waiting for threads",
    failed: "Synara couldn't wait for threads",
  },
  synara_send_message: {
    running: "Synara is sending a message",
    completed: "Synara sent a message",
    failed: "Synara couldn't send a message",
  },
  synara_read_kanban_board: {
    running: "Synara is reading the board",
    completed: "Synara read the board",
    failed: "Synara couldn't read the board",
  },
  synara_read_kanban_card: {
    running: "Synara is reading a board card",
    completed: "Synara read a board card",
    failed: "Synara couldn't read a board card",
  },
  synara_create_kanban_task: {
    running: "Synara is creating a board task",
    completed: "Synara created a board task",
    failed: "Synara couldn't create a board task",
  },
  synara_move_kanban_card: {
    running: "Synara is moving a board card",
    completed: "Synara moved a board card",
    failed: "Synara couldn't move a board card",
  },
  synara_show_visual: {
    running: "Synara is showing a visual",
    completed: "Synara showed a visual",
    failed: "Synara couldn't show a visual",
  },
  synara_create_todo: {
    running: "Synara is adding a to-do",
    completed: "Synara added a to-do",
    failed: "Synara couldn't add a to-do",
  },
  synara_list_todos: {
    running: "Synara is reading your to-dos",
    completed: "Synara read your to-dos",
    failed: "Synara couldn't read your to-dos",
  },
  synara_update_todo: {
    running: "Synara is updating a to-do",
    completed: "Synara updated a to-do",
    failed: "Synara couldn't update a to-do",
  },
  synara_interrupt_thread: {
    running: "Synara is interrupting a thread",
    completed: "Synara interrupted a thread",
    failed: "Synara couldn't interrupt a thread",
  },
  synara_set_thread_title: {
    running: "Synara is renaming a thread",
    completed: "Synara renamed a thread",
    failed: "Synara couldn't rename a thread",
  },
  synara_set_thread_archived: {
    running: "Synara is updating a thread",
    completed: "Synara updated a thread",
    failed: "Synara couldn't update a thread",
  },
  synara_create_automation: {
    running: "Synara is creating an automation",
    completed: "Synara created an automation",
    failed: "Synara couldn't create an automation",
  },
  synara_list_automations: {
    running: "Synara is listing automations",
    completed: "Synara listed automations",
    failed: "Synara couldn't list automations",
  },
  synara_view_automation: {
    running: "Synara is viewing an automation",
    completed: "Synara viewed an automation",
    failed: "Synara couldn't view an automation",
  },
  synara_update_automation: {
    running: "Synara is updating an automation",
    completed: "Synara updated an automation",
    failed: "Synara couldn't update an automation",
  },
  synara_update_automation_memory: {
    running: "Synara is updating automation memory",
    completed: "Synara updated automation memory",
    failed: "Synara couldn't update automation memory",
  },
  synara_remember: {
    running: "Synara is saving to Mind",
    completed: "Synara saved to Mind",
    failed: "Synara couldn't save to Mind",
  },
  synara_recall_memories: {
    running: "Synara is recalling from Mind",
    completed: "Synara recalled from Mind",
    failed: "Synara couldn't recall from Mind",
  },
  synara_confirm_memory: {
    running: "Synara is confirming a memory",
    completed: "Synara confirmed a memory",
    failed: "Synara couldn't confirm a memory",
  },
  synara_forget_memory: {
    running: "Synara is forgetting a memory",
    completed: "Synara forgot a memory",
    failed: "Synara couldn't forget a memory",
  },
  synara_memory_status: {
    running: "Synara is checking Mind",
    completed: "Synara checked Mind",
    failed: "Synara couldn't check Mind",
  },
  synara_report_automation_result: {
    running: "Synara is reporting an automation result",
    completed: "Synara reported an automation result",
    failed: "Synara couldn't report an automation result",
  },
  synara_cancel_automation: {
    running: "Synara is stopping an automation",
    completed: "Synara stopped an automation",
    failed: "Synara couldn't stop an automation",
  },
  synara_mates_list: {
    running: "Synara is checking your mates",
    completed: "Synara checked your mates",
    failed: "Synara couldn't check your mates",
  },
  synara_mate_delegate: {
    running: "Synara is handing this off to a mate",
    completed: "Synara handed this off to a mate",
    failed: "Synara couldn't hand this off to a mate",
  },
  synara_mate_delegations: {
    running: "Synara is checking hand-offs",
    completed: "Synara checked hand-offs",
    failed: "Synara couldn't check hand-offs",
  },
  synara_mate_propose: {
    running: "Synara is proposing a mate",
    completed: "Synara proposed a mate",
    failed: "Synara couldn't propose a mate",
  },
  synara_mate_suggest: {
    running: "Synara is suggesting mates",
    completed: "Synara suggested mates",
    failed: "Synara couldn't suggest mates",
  },
  synara_mate_add_project: {
    running: "Synara is adding a project",
    completed: "Synara added a project",
    failed: "Synara couldn't add a project",
  },
  ...SYNARA_BROWSER_TOOL_PRESENTATIONS,
  ...SYNARA_COMPUTER_TOOL_PRESENTATIONS,
} as const satisfies Record<string, SynaraMcpToolSourcePresentation>;

// Semantic presentation IDs are separate from the source titles used to classify historical events.
const SYNARA_MCP_TOOL_PRESENTATION_KEYS = {
  synara_computer_screenshot: {
    running: "common:synaraIsTakingAScreenshot",
    completed: "common:synaraTookAScreenshot",
    failed: "common:synaraCouldnTFinishTakingAScreenshot",
    cancelled: "common:synaraStoppedTakingAScreenshot",
  },
  synara_computer_get_state: {
    running: "common:synaraIsReadingTheScreen",
    completed: "common:synaraReadTheScreen",
    failed: "common:synaraCouldnTFinishReadingTheScreen",
    cancelled: "common:synaraStoppedReadingTheScreen",
  },
  synara_computer_get_screen_size: {
    running: "common:synaraIsMeasuringTheScreen",
    completed: "common:synaraMeasuredTheScreen",
    failed: "common:synaraCouldnTFinishMeasuringTheScreen",
    cancelled: "common:synaraStoppedMeasuringTheScreen",
  },
  synara_computer_list_windows: {
    running: "common:synaraIsListingWindows",
    completed: "common:synaraListedTheWindows",
    failed: "common:synaraCouldnTFinishListingWindows",
    cancelled: "common:synaraStoppedListingWindows",
  },
  synara_computer_list_apps: {
    running: "common:synaraIsListingApps",
    completed: "common:synaraListedTheApps",
    failed: "common:synaraCouldnTFinishListingApps",
    cancelled: "common:synaraStoppedListingApps",
  },
  synara_computer_verify_state: {
    running: "common:synaraIsCheckingDesktopState",
    completed: "common:synaraCheckedDesktopState",
    failed: "common:synaraCouldnTFinishCheckingDesktopState",
    cancelled: "common:synaraStoppedCheckingDesktopState",
  },
  synara_computer_zoom: {
    running: "common:synaraIsZoomingIntoAWindow",
    completed: "common:synaraZoomedIntoAWindow",
    failed: "common:synaraCouldnTFinishZoomingIntoAWindow",
    cancelled: "common:synaraStoppedZoomingIntoAWindow",
  },
  synara_computer_get_accessibility_tree: {
    running: "common:synaraIsListingAppsAndWindows",
    completed: "common:synaraListedAppsAndWindows",
    failed: "common:synaraCouldnTFinishListingAppsAndWindows",
    cancelled: "common:synaraStoppedListingAppsAndWindows",
  },
  synara_computer_get_cursor_position: {
    running: "common:synaraIsReadingTheCursorPosition",
    completed: "common:synaraReadTheCursorPosition",
    failed: "common:synaraCouldnTFinishReadingTheCursorPosition",
    cancelled: "common:synaraStoppedReadingTheCursorPosition",
  },
  synara_computer_help: {
    running: "common:synaraIsReadingTheComputerPlaybook",
    completed: "common:synaraReadTheComputerPlaybook",
    failed: "common:synaraCouldnTFinishReadingTheComputerPlaybook",
    cancelled: "common:synaraStoppedReadingTheComputerPlaybook",
  },
  synara_computer_click: {
    running: "common:synaraIsClickingTheDesktop",
    completed: "common:synaraClickedTheDesktop",
    failed: "common:synaraCouldnTFinishClickingTheDesktop",
    cancelled: "common:synaraStoppedClickingTheDesktop",
  },
  synara_computer_move_cursor: {
    running: "common:synaraIsMovingTheCursor",
    completed: "common:synaraMovedTheCursor",
    failed: "common:synaraCouldnTFinishMovingTheCursor",
    cancelled: "common:synaraStoppedMovingTheCursor",
  },
  synara_computer_drag: {
    running: "common:synaraIsDraggingOnTheDesktop",
    completed: "common:synaraDraggedOnTheDesktop",
    failed: "common:synaraCouldnTFinishDraggingOnTheDesktop",
    cancelled: "common:synaraStoppedDraggingOnTheDesktop",
  },
  synara_computer_scroll: {
    running: "common:synaraIsScrollingTheDesktop",
    completed: "common:synaraScrolledTheDesktop",
    failed: "common:synaraCouldnTFinishScrollingTheDesktop",
    cancelled: "common:synaraStoppedScrollingTheDesktop",
  },
  synara_computer_type_text: {
    running: "common:synaraIsTypingOnTheDesktop",
    completed: "common:synaraTypedOnTheDesktop",
    failed: "common:synaraCouldnTFinishTypingOnTheDesktop",
    cancelled: "common:synaraStoppedTypingOnTheDesktop",
  },
  synara_computer_press_key: {
    running: "common:synaraIsPressingAKey",
    completed: "common:synaraPressedAKey",
    failed: "common:synaraCouldnTFinishPressingAKey",
    cancelled: "common:synaraStoppedPressingAKey",
  },
  synara_computer_set_value: {
    running: "common:synaraIsSettingAField",
    completed: "common:synaraSetAField",
    failed: "common:synaraCouldnTFinishSettingAField",
    cancelled: "common:synaraStoppedSettingAField",
  },
  synara_computer_select_text: {
    running: "common:synaraIsSelectingText",
    completed: "common:synaraSelectedText",
    failed: "common:synaraCouldnTFinishSelectingText",
    cancelled: "common:synaraStoppedSelectingText",
  },
  synara_computer_perform_action: {
    running: "common:synaraIsActivatingAControl",
    completed: "common:synaraActivatedAControl",
    failed: "common:synaraCouldnTFinishActivatingAControl",
    cancelled: "common:synaraStoppedActivatingAControl",
  },
  synara_computer_launch_app: {
    running: "common:synaraIsOpeningAnApp",
    completed: "common:synaraOpenedAnApp",
    failed: "common:synaraCouldnTFinishOpeningAnApp",
    cancelled: "common:synaraStoppedOpeningAnApp",
  },
  synara_computer_activate_window: {
    running: "common:synaraIsActivatingAWindow",
    completed: "common:synaraActivatedAWindow",
    failed: "common:synaraCouldnTFinishActivatingAWindow",
    cancelled: "common:synaraStoppedActivatingAWindow",
  },
  synara_computer_set_window_frame: {
    running: "common:synaraIsMovingOrResizingAWindow",
    completed: "common:synaraMovedOrResizedAWindow",
    failed: "common:synaraCouldnTFinishMovingOrResizingAWindow",
    cancelled: "common:synaraStoppedMovingOrResizingAWindow",
  },
  synara_computer_invoke_menu: {
    running: "common:synaraIsInvokingAMenuItem",
    completed: "common:synaraInvokedAMenuItem",
    failed: "common:synaraCouldnTFinishInvokingAMenuItem",
    cancelled: "common:synaraStoppedInvokingAMenuItem",
  },
  synara_computer_kill_app: {
    running: "common:synaraIsForceQuittingAnApp",
    completed: "common:synaraForceQuitAnApp",
    failed: "common:synaraCouldnTFinishForceQuittingAnApp",
    cancelled: "common:synaraStoppedForceQuittingAnApp",
  },
  synara_computer_set_window_minimized: {
    running: "common:synaraIsChangingAWindowSVisibility",
    completed: "common:synaraChangedAWindowSVisibility",
    failed: "common:synaraCouldnTFinishChangingAWindowSVisibility",
    cancelled: "common:synaraStoppedChangingAWindowSVisibility",
  },
  synara_computer_set_app_visibility: {
    running: "common:synaraIsChangingAnAppSVisibility",
    completed: "common:synaraChangedAnAppSVisibility",
    failed: "common:synaraCouldnTFinishChangingAnAppSVisibility",
    cancelled: "common:synaraStoppedChangingAnAppSVisibility",
  },
  synara_computer_wait: {
    running: "common:synaraIsWaitingForTheDesktop",
    completed: "common:synaraWaitedForTheDesktop",
    failed: "common:synaraCouldnTFinishWaitingForTheDesktop",
    cancelled: "common:synaraStoppedWaitingForTheDesktop",
  },
  synara_computer_read_clipboard: {
    running: "common:synaraIsReadingTheClipboard",
    completed: "common:synaraReadTheClipboard",
    failed: "common:synaraCouldnTFinishReadingTheClipboard",
    cancelled: "common:synaraStoppedReadingTheClipboard",
  },
  synara_computer_write_clipboard: {
    running: "common:synaraIsWritingToTheClipboard",
    completed: "common:synaraWroteToTheClipboard",
    failed: "common:synaraCouldnTFinishWritingToTheClipboard",
    cancelled: "common:synaraStoppedWritingToTheClipboard",
  },
  synara_computer_paste: {
    running: "common:synaraIsPastingText",
    completed: "common:synaraPastedText",
    failed: "common:synaraCouldnTFinishPastingText",
    cancelled: "common:synaraStoppedPastingText",
  },
  synara_computer_run: {
    running: "common:synaraIsRunningADesktopSequence",
    completed: "common:synaraRanADesktopSequence",
    failed: "common:synaraCouldnTFinishRunningADesktopSequence",
    cancelled: "common:synaraStoppedRunningADesktopSequence",
  },
  synara_computer_inspect: {
    running: "common:synaraIsInspectingTheComputer",
    completed: "common:synaraInspectedTheComputer",
    failed: "common:synaraCouldnTFinishInspectingTheComputer",
    cancelled: "common:synaraStoppedInspectingTheComputer",
  },
  synara_computer_spaces: {
    running: "common:synaraIsInspectingDesktopSpaces",
    completed: "common:synaraInspectedDesktopSpaces",
    failed: "common:synaraCouldnTFinishInspectingDesktopSpaces",
    cancelled: "common:synaraStoppedInspectingDesktopSpaces",
  },
  synara_computer_browser_state: {
    running: "common:synaraIsReadingTheBrowserPage",
    completed: "common:synaraReadTheBrowserPage",
    failed: "common:synaraCouldnTFinishReadingTheBrowserPage",
    cancelled: "common:synaraStoppedReadingTheBrowserPage",
  },
  synara_computer_browser_prepare: {
    running: "common:synaraIsPreparingABrowser",
    completed: "common:synaraPreparedABrowser",
    failed: "common:synaraCouldnTFinishPreparingABrowser",
    cancelled: "common:synaraStoppedPreparingABrowser",
  },
  synara_computer_browser_navigate: {
    running: "common:synaraIsOpeningABrowserPage",
    completed: "common:synaraOpenedABrowserPage",
    failed: "common:synaraCouldnTFinishOpeningABrowserPage",
    cancelled: "common:synaraStoppedOpeningABrowserPage",
  },
  synara_computer_browser_click: {
    running: "common:synaraIsClickingInTheBrowser",
    completed: "common:synaraClickedInTheBrowser",
    failed: "common:synaraCouldnTFinishClickingInTheBrowser",
    cancelled: "common:synaraStoppedClickingInTheBrowser",
  },
  synara_computer_browser_type: {
    running: "common:synaraIsTypingInABrowserField",
    completed: "common:synaraTypedInABrowserField",
    failed: "common:synaraCouldnTFinishTypingInABrowserField",
    cancelled: "common:synaraStoppedTypingInABrowserField",
  },
  synara_computer_browser_dialog: {
    running: "common:synaraIsHandlingABrowserDialog",
    completed: "common:synaraHandledABrowserDialog",
    failed: "common:synaraCouldnTFinishHandlingABrowserDialog",
    cancelled: "common:synaraStoppedHandlingABrowserDialog",
  },
  synara_computer_browser_upload: {
    running: "common:synaraIsAttachingFilesInTheBrowser",
    completed: "common:synaraAttachedFilesInTheBrowser",
    failed: "common:synaraCouldnTFinishAttachingFilesInTheBrowser",
    cancelled: "common:synaraStoppedAttachingFilesInTheBrowser",
  },
  synara_computer_browser_download: {
    running: "common:synaraIsDownloadingAFile",
    completed: "common:synaraDownloadedAFile",
    failed: "common:synaraCouldnTFinishDownloadingAFile",
    cancelled: "common:synaraStoppedDownloadingAFile",
  },
  synara_computer_browser_pointer: {
    running: "common:synaraIsUsingThePointerInTheBrowser",
    completed: "common:synaraUsedThePointerInTheBrowser",
    failed: "common:synaraCouldnTFinishUsingThePointerInThe",
    cancelled: "common:synaraStoppedUsingThePointerInTheBrowser",
  },
  synara_computer_browser_press: {
    running: "common:synaraIsPressingEnterInTheBrowser",
    completed: "common:synaraPressedEnterInTheBrowser",
    failed: "common:synaraCouldnTFinishPressingEnterInTheBrowser",
    cancelled: "common:synaraStoppedPressingEnterInTheBrowser",
  },
  synara_context: {
    running: "chat:synaraIsCheckingItsContext",
    completed: "chat:synaraCheckedItsContext",
    failed: "chat:synaraCouldnTCheckItsContext",
    cancelled: "common:synaraStoppedCheckingItsContext",
  },
  synara_capabilities: {
    running: "chat:synaraIsCheckingAvailableAgents",
    completed: "chat:synaraCheckedAvailableAgents",
    failed: "chat:synaraCouldnTCheckAvailableAgents",
    cancelled: "common:synaraStoppedCheckingAvailableAgents",
  },
  synara_overview: {
    running: "chat:synaraIsGatheringAnOverview",
    completed: "chat:synaraGatheredAnOverview",
    failed: "chat:synaraCouldnTGatherAnOverview",
    cancelled: "common:synaraStoppedGatheringAnOverview",
  },
  synara_list_allowed_projects: {
    running: "chat:synaraIsListingAllowedProjects",
    completed: "chat:synaraListedAllowedProjects",
    failed: "chat:synaraCouldnTListAllowedProjects",
    cancelled: "common:synaraStoppedListingAllowedProjects",
  },
  synara_create_task: {
    running: "chat:synaraIsCreatingATask",
    completed: "chat:synaraCreatedATask",
    failed: "chat:synaraCouldnTCreateATask",
    cancelled: "common:synaraStoppedCreatingATask",
  },
  synara_wait_for_task: {
    running: "chat:synaraIsWaitingForATask",
    completed: "chat:synaraFinishedWaitingForATask",
    failed: "chat:synaraCouldnTWaitForATask",
    cancelled: "common:synaraStoppedWaitingForATask",
  },
  synara_read_task: {
    running: "chat:synaraIsReadingATask",
    completed: "chat:synaraReadATask",
    failed: "chat:synaraCouldnTReadATask",
    cancelled: "common:synaraStoppedReadingATask",
  },
  synara_list_projects: {
    running: "chat:synaraIsListingProjects",
    completed: "chat:synaraListedProjects",
    failed: "chat:synaraCouldnTListProjects",
    cancelled: "common:synaraStoppedListingProjects",
  },
  synara_list_threads: {
    running: "chat:synaraIsListingThreads",
    completed: "chat:synaraListedThreads",
    failed: "chat:synaraCouldnTListThreads",
    cancelled: "common:synaraStoppedListingThreads",
  },
  synara_read_thread: {
    running: "chat:synaraIsReadingAThread",
    completed: "chat:synaraReadAThread",
    failed: "chat:synaraCouldnTReadAThread",
    cancelled: "common:synaraStoppedReadingAThread",
  },
  synara_read_thread_activity: {
    running: "chat:synaraIsReadingThreadActivity",
    completed: "chat:synaraReadThreadActivity",
    failed: "chat:synaraCouldnTReadThreadActivity",
    cancelled: "common:synaraStoppedReadingThreadActivity",
  },
  synara_read_thread_events: {
    running: "chat:synaraIsReadingThreadEvents",
    completed: "chat:synaraReadThreadEvents",
    failed: "chat:synaraCouldnTReadThreadEvents",
    cancelled: "common:synaraStoppedReadingThreadEvents",
  },
  synara_read_thread_runtime_events: {
    running: "chat:synaraIsReadingThreadRuntimeEvents",
    completed: "chat:synaraReadThreadRuntimeEvents",
    failed: "chat:synaraCouldnTReadThreadRuntimeEvents",
    cancelled: "common:synaraStoppedReadingThreadRuntimeEvents",
  },
  synara_diagnose_thread: {
    running: "chat:synaraIsDiagnosingAThread",
    completed: "chat:synaraDiagnosedAThread",
    failed: "chat:synaraCouldnTDiagnoseAThread",
    cancelled: "common:synaraStoppedDiagnosingAThread",
  },
  synara_create_thread: {
    running: "chat:synaraIsCreatingAThread",
    completed: "chat:synaraCreatedAThread",
    failed: "chat:synaraCouldnTCreateAThread",
    cancelled: "common:synaraStoppedCreatingAThread",
  },
  synara_create_threads: {
    running: "chat:synaraIsCreatingThreads",
    completed: "chat:synaraCreatedThreads",
    failed: "chat:synaraCouldnTCreateThreads",
    cancelled: "common:synaraStoppedCreatingThreads",
  },
  synara_wait_for_threads: {
    running: "chat:synaraIsWaitingForThreads",
    completed: "chat:synaraFinishedWaitingForThreads",
    failed: "chat:synaraCouldnTWaitForThreads",
    cancelled: "common:synaraStoppedWaitingForThreads",
  },
  synara_send_message: {
    running: "chat:synaraIsSendingAMessage",
    completed: "chat:synaraSentAMessage",
    failed: "chat:synaraCouldnTSendAMessage",
    cancelled: "common:synaraStoppedSendingAMessage",
  },
  synara_read_kanban_board: {
    running: "chat:synaraIsReadingTheBoard",
    completed: "chat:synaraReadTheBoard",
    failed: "chat:synaraCouldnTReadTheBoard",
    cancelled: "common:synaraStoppedReadingTheBoard",
  },
  synara_read_kanban_card: {
    running: "chat:synaraIsReadingABoardCard",
    completed: "chat:synaraReadABoardCard",
    failed: "chat:synaraCouldnTReadABoardCard",
    cancelled: "common:synaraStoppedReadingABoardCard",
  },
  synara_create_kanban_task: {
    running: "chat:synaraIsCreatingABoardTask",
    completed: "chat:synaraCreatedABoardTask",
    failed: "chat:synaraCouldnTCreateABoardTask",
    cancelled: "common:synaraStoppedCreatingABoardTask",
  },
  synara_move_kanban_card: {
    running: "chat:synaraIsMovingABoardCard",
    completed: "chat:synaraMovedABoardCard",
    failed: "chat:synaraCouldnTMoveABoardCard",
    cancelled: "common:synaraStoppedMovingABoardCard",
  },
  synara_show_visual: {
    running: "chat:synaraIsShowingAVisual",
    completed: "chat:synaraShowedAVisual",
    failed: "chat:synaraCouldnTShowAVisual",
    cancelled: "common:synaraStoppedShowingAVisual",
  },
  synara_create_todo: {
    running: "chat:synaraIsAddingAToDo",
    completed: "chat:synaraAddedAToDo",
    failed: "chat:synaraCouldnTAddAToDo",
    cancelled: "common:synaraStoppedAddingAToDo",
  },
  synara_list_todos: {
    running: "chat:synaraIsReadingYourToDos",
    completed: "chat:synaraReadYourToDos",
    failed: "chat:synaraCouldnTReadYourToDos",
    cancelled: "common:synaraStoppedReadingYourToDos",
  },
  synara_update_todo: {
    running: "chat:synaraIsUpdatingAToDo",
    completed: "chat:synaraUpdatedAToDo",
    failed: "chat:synaraCouldnTUpdateAToDo",
    cancelled: "common:synaraStoppedUpdatingAToDo",
  },
  synara_interrupt_thread: {
    running: "chat:synaraIsInterruptingAThread",
    completed: "chat:synaraInterruptedAThread",
    failed: "chat:synaraCouldnTInterruptAThread",
    cancelled: "common:synaraStoppedInterruptingAThread",
  },
  synara_set_thread_title: {
    running: "chat:synaraIsRenamingAThread",
    completed: "chat:synaraRenamedAThread",
    failed: "chat:synaraCouldnTRenameAThread",
    cancelled: "common:synaraStoppedRenamingAThread",
  },
  synara_set_thread_archived: {
    running: "chat:synaraIsUpdatingAThread",
    completed: "chat:synaraUpdatedAThread",
    failed: "chat:synaraCouldnTUpdateAThread",
    cancelled: "common:synaraStoppedUpdatingAThread",
  },
  synara_create_automation: {
    running: "chat:synaraIsCreatingAnAutomation",
    completed: "chat:synaraCreatedAnAutomation",
    failed: "chat:synaraCouldnTCreateAnAutomation",
    cancelled: "common:synaraStoppedCreatingAnAutomation",
  },
  synara_list_automations: {
    running: "chat:synaraIsListingAutomations",
    completed: "chat:synaraListedAutomations",
    failed: "chat:synaraCouldnTListAutomations",
    cancelled: "common:synaraStoppedListingAutomations",
  },
  synara_view_automation: {
    running: "chat:synaraIsViewingAnAutomation",
    completed: "chat:synaraViewedAnAutomation",
    failed: "chat:synaraCouldnTViewAnAutomation",
    cancelled: "common:synaraStoppedViewingAnAutomation",
  },
  synara_update_automation: {
    running: "chat:synaraIsUpdatingAnAutomation",
    completed: "chat:synaraUpdatedAnAutomation",
    failed: "chat:synaraCouldnTUpdateAnAutomation",
    cancelled: "common:synaraStoppedUpdatingAnAutomation",
  },
  synara_update_automation_memory: {
    running: "chat:synaraIsUpdatingAutomationMemory",
    completed: "chat:synaraUpdatedAutomationMemory",
    failed: "chat:synaraCouldnTUpdateAutomationMemory",
    cancelled: "common:synaraStoppedUpdatingAutomationMemory",
  },
  synara_report_automation_result: {
    running: "chat:synaraIsReportingAnAutomationResult",
    completed: "chat:synaraReportedAnAutomationResult",
    failed: "chat:synaraCouldnTReportAnAutomationResult",
    cancelled: "common:synaraStoppedReportingAnAutomationResult",
  },
  synara_cancel_automation: {
    running: "chat:synaraIsStoppingAnAutomation",
    completed: "chat:synaraStoppedAnAutomation",
    failed: "chat:synaraCouldnTStopAnAutomation",
    cancelled: "common:synaraStoppedStoppingAnAutomation",
  },
  synara_mates_list: {
    running: "chat:synaraIsCheckingYourMates",
    completed: "chat:synaraCheckedYourMates",
    failed: "chat:synaraCouldnTCheckYourMates",
    cancelled: "common:synaraStoppedCheckingYourMates",
  },
  synara_mate_delegate: {
    running: "chat:synaraIsHandingThisOffToABot",
    completed: "chat:synaraHandedThisOffToABot",
    failed: "chat:synaraCouldnTHandThisOffToABot",
    cancelled: "common:synaraStoppedHandingThisOffToABot",
  },
  synara_mate_delegations: {
    running: "chat:synaraIsCheckingHandOffs",
    completed: "chat:synaraCheckedHandOffs",
    failed: "chat:synaraCouldnTCheckHandOffs",
    cancelled: "common:synaraStoppedCheckingHandOffs",
  },
  synara_mate_propose: {
    running: "chat:synaraIsProposingABot",
    completed: "chat:synaraProposedABot",
    failed: "chat:synaraCouldnTProposeABot",
    cancelled: "common:synaraStoppedProposingABot",
  },
  synara_mate_suggest: {
    running: "chat:synaraIsSuggestingMates",
    completed: "chat:synaraSuggestedMates",
    failed: "chat:synaraCouldnTSuggestMates",
    cancelled: "common:synaraStoppedSuggestingMates",
  },
  synara_mate_add_project: {
    running: "chat:synaraIsAddingAProject",
    completed: "chat:synaraAddedAProject",
    failed: "chat:synaraCouldnTAddAProject",
    cancelled: "common:synaraStoppedAddingAProject",
  },
  synara_browser_status: {
    running: "common:checkBrowserStatus",
    completed: "common:checkBrowserStatus",
    failed: "common:checkBrowserStatus",
    cancelled: "common:cancelledCheckBrowserStatus",
  },
  synara_browser_tabs: {
    running: "common:listBrowserTabs",
    completed: "common:listBrowserTabs",
    failed: "common:listBrowserTabs",
    cancelled: "common:cancelledListBrowserTabs",
  },
  synara_browser_open: {
    running: "common:openBrowserTab",
    completed: "common:openBrowserTab",
    failed: "common:openBrowserTab",
    cancelled: "common:cancelledOpenBrowserTab",
  },
  synara_browser_navigate: {
    running: "common:navigateBrowserTab",
    completed: "common:navigateBrowserTab",
    failed: "common:navigateBrowserTab",
    cancelled: "common:cancelledNavigateBrowserTab",
  },
  synara_browser_back: {
    running: "common:goBackInBrowserHistory",
    completed: "common:goBackInBrowserHistory",
    failed: "common:goBackInBrowserHistory",
    cancelled: "common:cancelledGoBackInBrowserHistory",
  },
  synara_browser_forward: {
    running: "common:goForwardInBrowserHistory",
    completed: "common:goForwardInBrowserHistory",
    failed: "common:goForwardInBrowserHistory",
    cancelled: "common:cancelledGoForwardInBrowserHistory",
  },
  synara_browser_reload: {
    running: "common:reloadBrowserPage",
    completed: "common:reloadBrowserPage",
    failed: "common:reloadBrowserPage",
    cancelled: "common:cancelledReloadBrowserPage",
  },
  synara_browser_resize: {
    running: "common:resizeBrowserViewport",
    completed: "common:resizeBrowserViewport",
    failed: "common:resizeBrowserViewport",
    cancelled: "common:cancelledResizeBrowserViewport",
  },
  synara_browser_screenshot: {
    running: "common:captureBrowserScreenshot",
    completed: "common:captureBrowserScreenshot",
    failed: "common:captureBrowserScreenshot",
    cancelled: "common:cancelledCaptureBrowserScreenshot",
  },
  synara_browser_logs: {
    running: "common:readBrowserDiagnostics",
    completed: "common:readBrowserDiagnostics",
    failed: "common:readBrowserDiagnostics",
    cancelled: "common:cancelledReadBrowserDiagnostics",
  },
  synara_browser_upload: {
    running: "common:uploadWorkspaceFiles",
    completed: "common:uploadWorkspaceFiles",
    failed: "common:uploadWorkspaceFiles",
    cancelled: "common:cancelledUploadWorkspaceFiles",
  },
  synara_browser_run: {
    running: "common:runBrowserActions",
    completed: "common:runBrowserActions",
    failed: "common:runBrowserActions",
    cancelled: "common:cancelledRunBrowserActions",
  },
  synara_browser_close: {
    running: "common:closeBrowserTab",
    completed: "common:closeBrowserTab",
    failed: "common:closeBrowserTab",
    cancelled: "common:cancelledCloseBrowserTab",
  },
  synara_browser_snapshot: {
    running: "chat:snapshotBrowserPage",
    completed: "chat:snapshotBrowserPage",
    failed: "chat:snapshotBrowserPage",
    cancelled: "common:cancelledSnapshotBrowserPage",
  },
  synara_browser_webmcp_tools: {
    running: "chat:discoverPageWebMCPTools",
    completed: "chat:discoverPageWebMCPTools",
    failed: "chat:discoverPageWebMCPTools",
    cancelled: "common:cancelledDiscoverPageWebMCPTools",
  },
  synara_browser_webmcp_call: {
    running: "chat:callPageWebMCPTool",
    completed: "chat:callPageWebMCPTool",
    failed: "chat:callPageWebMCPTool",
    cancelled: "common:cancelledCallPageWebMCPTool",
  },
  synara_browser_click: {
    running: "chat:clickBrowserTarget",
    completed: "chat:clickBrowserTarget",
    failed: "chat:clickBrowserTarget",
    cancelled: "common:cancelledClickBrowserTarget",
  },
  synara_browser_hover: {
    running: "chat:hoverBrowserTarget",
    completed: "chat:hoverBrowserTarget",
    failed: "chat:hoverBrowserTarget",
    cancelled: "common:cancelledHoverBrowserTarget",
  },
  synara_browser_drag: {
    running: "chat:dragBetweenBrowserTargets",
    completed: "chat:dragBetweenBrowserTargets",
    failed: "chat:dragBetweenBrowserTargets",
    cancelled: "common:cancelledDragBetweenBrowserTargets",
  },
  synara_browser_type: {
    running: "chat:typeIntoBrowserTarget",
    completed: "chat:typeIntoBrowserTarget",
    failed: "chat:typeIntoBrowserTarget",
    cancelled: "common:cancelledTypeIntoBrowserTarget",
  },
  synara_browser_select: {
    running: "chat:selectBrowserOptions",
    completed: "chat:selectBrowserOptions",
    failed: "chat:selectBrowserOptions",
    cancelled: "common:cancelledSelectBrowserOptions",
  },
  synara_browser_press: {
    running: "chat:pressBrowserKeys",
    completed: "chat:pressBrowserKeys",
    failed: "chat:pressBrowserKeys",
    cancelled: "common:cancelledPressBrowserKeys",
  },
  synara_browser_scroll: {
    running: "chat:scrollBrowserPage",
    completed: "chat:scrollBrowserPage",
    failed: "chat:scrollBrowserPage",
    cancelled: "common:cancelledScrollBrowserPage",
  },
  synara_browser_wait: {
    running: "chat:waitForBrowserCondition",
    completed: "chat:waitForBrowserCondition",
    failed: "chat:waitForBrowserCondition",
    cancelled: "common:cancelledWaitForBrowserCondition",
  },
  synara_browser_evaluate: {
    running: "chat:evaluateBrowserExpression",
    completed: "chat:evaluateBrowserExpression",
    failed: "chat:evaluateBrowserExpression",
    cancelled: "common:cancelledEvaluateBrowserExpression",
  },
  // Mind tools have no localized catalog entries yet; `t` passes these
  // English source strings through unchanged.
  synara_remember: {
    running: "Synara is saving to Mind",
    completed: "Synara saved to Mind",
    failed: "Synara couldn't save to Mind",
    cancelled: "Synara stopped saving to Mind",
  },
  synara_recall_memories: {
    running: "Synara is recalling from Mind",
    completed: "Synara recalled from Mind",
    failed: "Synara couldn't recall from Mind",
    cancelled: "Synara stopped recalling from Mind",
  },
  synara_confirm_memory: {
    running: "Synara is confirming a memory",
    completed: "Synara confirmed a memory",
    failed: "Synara couldn't confirm a memory",
    cancelled: "Synara stopped confirming a memory",
  },
  synara_forget_memory: {
    running: "Synara is forgetting a memory",
    completed: "Synara forgot a memory",
    failed: "Synara couldn't forget a memory",
    cancelled: "Synara stopped forgetting a memory",
  },
  synara_memory_status: {
    running: "Synara is checking Mind",
    completed: "Synara checked Mind",
    failed: "Synara couldn't check Mind",
    cancelled: "Synara stopped checking Mind",
  },
} as const satisfies Record<
  keyof typeof SYNARA_MCP_TOOL_PRESENTATIONS,
  Record<SynaraMcpToolStatus, string>
>;

function normalizeSynaraMcpIdentifier(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const SYNARA_BROWSER_TOOL_NAME_BY_PRESENTATION = new Map<string, SynaraBrowserToolName>(
  BROWSER_HISTORY_TOOL_NAMES.map((toolName) => [
    normalizeSynaraMcpIdentifier(BROWSER_HISTORY_TITLES[toolName]),
    `synara_${toolName}`,
  ]),
);

const SYNARA_MCP_TOOL_PRESENTATION_ENTRIES = Object.entries(SYNARA_MCP_TOOL_PRESENTATIONS).map(
  ([toolName, presentation]) => ({
    toolName,
    presentation,
    normalizedRunning: normalizeSynaraMcpIdentifier(presentation.running),
    normalizedCompleted: normalizeSynaraMcpIdentifier(presentation.completed),
    normalizedFailed: normalizeSynaraMcpIdentifier(presentation.failed),
  }),
);

function extractSynaraMcpToolName(normalizedCandidate: string): string | null {
  if (BROWSER_TOOL_NAME_SET.has(normalizedCandidate)) {
    return `synara_${normalizedCandidate}`;
  }
  if (normalizedCandidate.startsWith("mcp_synara_synara_")) {
    return normalizedCandidate.slice("mcp_synara_".length);
  }
  if (normalizedCandidate.startsWith("mcp_synara_")) {
    return `synara_${normalizedCandidate.slice("mcp_synara_".length)}`;
  }
  if (normalizedCandidate.startsWith("synara_synara_")) {
    return normalizedCandidate.slice("synara_".length);
  }
  if (normalizedCandidate.startsWith("synara_")) {
    return normalizedCandidate;
  }
  return null;
}

function resolveSynaraBrowserToolName(
  candidates: ReadonlyArray<string | null | undefined>,
): SynaraBrowserToolName | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const normalizedCandidate = normalizeSynaraMcpIdentifier(candidate);
    const extractedToolName = extractSynaraMcpToolName(normalizedCandidate);
    const candidateToolName =
      extractedToolName ??
      SYNARA_BROWSER_TOOL_NAME_BY_PRESENTATION.get(normalizedCandidate) ??
      normalizedCandidate;
    if (candidateToolName in SYNARA_BROWSER_TOOL_PRESENTATIONS) {
      return candidateToolName as SynaraBrowserToolName;
    }
  }
  return null;
}

function fallbackSynaraMcpToolPresentation(
  toolName: string,
  translate: typeof t,
): SynaraMcpToolPresentation {
  const action =
    toolName
      .replace(/^synara_/, "")
      .replace(/_+/g, " ")
      .trim() || translate("chat:anAction");
  return {
    running: translate("chat:synaraIsHandling", { action }),
    completed: translate("chat:synaraHandled", { action }),
    failed: translate("chat:synaraCouldnTHandle", { action }),
    cancelled: translate("chat:synaraStoppedHandling", { action }),
  };
}

function localizeSynaraMcpToolPresentation(
  toolName: keyof typeof SYNARA_MCP_TOOL_PRESENTATIONS,
  translate: typeof t,
): SynaraMcpToolPresentation {
  const keys = SYNARA_MCP_TOOL_PRESENTATION_KEYS[toolName];
  return {
    running: translate(keys.running),
    completed: translate(keys.completed),
    failed: translate(keys.failed),
    cancelled: translate(keys.cancelled),
  };
}

function resolveSynaraMcpToolPresentation(
  candidates: ReadonlyArray<string | null | undefined>,
  translate: typeof t,
): SynaraMcpToolPresentation | null {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const normalizedCandidate = normalizeSynaraMcpIdentifier(candidate);
    for (const entry of SYNARA_MCP_TOOL_PRESENTATION_ENTRIES) {
      if (
        normalizedCandidate === entry.normalizedRunning ||
        normalizedCandidate === entry.normalizedCompleted ||
        normalizedCandidate === entry.normalizedFailed
      ) {
        return localizeSynaraMcpToolPresentation(
          entry.toolName as keyof typeof SYNARA_MCP_TOOL_PRESENTATIONS,
          translate,
        );
      }
    }
    const toolName = extractSynaraMcpToolName(normalizedCandidate);
    const knownPresentation = toolName
      ? (SYNARA_MCP_TOOL_PRESENTATIONS[toolName as keyof typeof SYNARA_MCP_TOOL_PRESENTATIONS] as
          | SynaraMcpToolSourcePresentation
          | undefined)
      : undefined;
    if (knownPresentation) {
      return localizeSynaraMcpToolPresentation(
        toolName as keyof typeof SYNARA_MCP_TOOL_PRESENTATIONS,
        translate,
      );
    }
    // Free-text summaries (e.g. reconciler activity lines) can begin with the
    // word "Synara" and normalize into a fake tool identifier; only
    // identifier-shaped candidates may take an invented fallback presentation.
    if (/\s/.test(candidate.trim())) {
      continue;
    }
    if (normalizedCandidate.startsWith("synara_is_handling_")) {
      return fallbackSynaraMcpToolPresentation(
        `synara_${normalizedCandidate.slice("synara_is_handling_".length)}`,
        translate,
      );
    }
    if (normalizedCandidate.startsWith("synara_handled_")) {
      return fallbackSynaraMcpToolPresentation(
        `synara_${normalizedCandidate.slice("synara_handled_".length)}`,
        translate,
      );
    }
    if (normalizedCandidate.startsWith("synara_couldn_t_handle_")) {
      return fallbackSynaraMcpToolPresentation(
        `synara_${normalizedCandidate.slice("synara_couldn_t_handle_".length)}`,
        translate,
      );
    }
    if (!toolName) {
      continue;
    }
    return fallbackSynaraMcpToolPresentation(toolName, translate);
  }
  return null;
}

export type SynaraMcpToolStatus = "running" | "completed" | "failed" | "cancelled";

export interface SynaraMcpToolTitleInput {
  readonly toolName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly fallbackLabel?: string | null | undefined;
  readonly status?: SynaraMcpToolStatus | undefined;
}

export function isSynaraBrowserToolCall(input: SynaraMcpToolTitleInput): boolean {
  return resolveSynaraBrowserToolName([input.toolName, input.title, input.fallbackLabel]) !== null;
}

// Every provider exposes Synara's MCP tools differently: MCP, dynamic, and even
// file-change rows can all represent the same gateway action. Normalize by tool
// identity instead of provider item type so transport details never reach the UI.
export function deriveSynaraMcpToolTitle(
  input: SynaraMcpToolTitleInput,
  translate: typeof t = t,
): string | null {
  const presentation = resolveSynaraMcpToolPresentation(
    [input.toolName, input.title, input.fallbackLabel],
    translate,
  );
  if (!presentation) {
    return null;
  }
  return presentation[input.status ?? "completed"];
}

export function sanitizeSynaraMcpToolPreview(
  input: {
    readonly preview?: string | null | undefined;
    readonly heading: string;
    readonly status?: SynaraMcpToolStatus | undefined;
  },
  translate: typeof t = t,
): string | null {
  const preview = input.preview?.trim();
  if (!preview) return null;
  const previewTitle = deriveSynaraMcpToolTitle(
    { title: preview, status: input.status },
    translate,
  );
  if (
    previewTitle &&
    normalizeToolTextForComparison(previewTitle) === normalizeToolTextForComparison(input.heading)
  ) {
    return null;
  }
  return preview;
}

export function deriveReadableToolTitle(
  input: ReadableToolTitleInput,
  translate: typeof t = t,
): string | null {
  const normalizedTitle = normalizeCompactToolLabel(input.title ?? "");
  const normalizedFallback = normalizeCompactToolLabel(input.fallbackLabel);
  const commandLabel = input.command
    ? deriveReadableCommandDisplay(input.command, input.isRunning, translate).verb
    : null;
  const commandLike = input.itemType === "command_execution" || input.requestKind === "command";

  // Derive a verbal label from requestKind when the title is generic
  const requestKindLabel = humanizeRequestKind(input.requestKind, input.itemType, translate);

  if (normalizedTitle.length > 0 && !isGenericToolTitle(normalizedTitle)) {
    return (input.itemType === "mcp_tool_call" || input.itemType === "dynamic_tool_call") &&
      /[_-]/.test(normalizedTitle)
      ? (normalizeToolDescriptor(normalizedTitle, translate) ?? normalizedTitle)
      : normalizedTitle;
  }

  if (commandLike && commandLabel) {
    return commandLabel;
  }

  const descriptor = normalizeToolDescriptor(
    extractToolDescriptorFromPayload(input.payload),
    translate,
  );
  if (descriptor && !isGenericToolTitle(descriptor)) {
    return descriptor;
  }

  // A generic request kind describes the transport, while the payload can name
  // the actual tool. Only use it after the provider metadata has been checked.
  if (requestKindLabel) {
    return requestKindLabel;
  }

  if (normalizedFallback.length > 0 && !isGenericToolTitle(normalizedFallback)) {
    return normalizedFallback;
  }
  if (normalizedTitle.length > 0) {
    return normalizedTitle;
  }
  if (normalizedFallback.length > 0) {
    return normalizedFallback;
  }
  return null;
}

export interface ReadableCommandDisplay {
  readonly verb: string;
  readonly target: string;
  readonly fullCommand: string;
}

// "read" and "search" split the read-only inspections so a file read and a
// pattern search wear different glyphs; listings (`ls`) are plain commands.
export type CommandVisualKind = "read" | "search" | "git" | "github" | "terminal";

function humanizeRequestKind(
  requestKind: ReadableToolTitleInput["requestKind"],
  itemType: ReadableToolTitleInput["itemType"],
  translate: typeof t,
): string | null {
  if (requestKind === "file-read") return translate("chat:detail_read", { context: "command" });
  if (requestKind === "file-change" || itemType === "file_change")
    return translate("chat:timeline_edited");
  if (requestKind === "tool") return translate("chat:tool");
  // Don't handle command types here — let humanizeCommandToolLabel produce more specific labels
  if (itemType === "web_search") return translate("chat:searchedTheWeb");
  if (itemType === "image_generation") return translate("chat:generatedImage_generatedImage");
  if (itemType === "image_view") return translate("chat:viewedImage");
  if (itemType === "collab_agent_tool_call") return translate("chat:agentTask");
  return null;
}

export function isGenericToolTitle(value: string): boolean {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (
    normalized === "tool" ||
    normalized === "tool call" ||
    normalized === "dynamic tool call" ||
    normalized === "mcp tool call" ||
    normalized === "agent task" ||
    normalized === "subagent task" ||
    normalized === "task" ||
    normalized === "command run" ||
    normalized === "ran command" ||
    normalized === "running command" ||
    normalized === "command execution" ||
    normalized === "file change" ||
    normalized === "find" ||
    normalized === "read file"
  );
}

function normalizeToolDescriptor(value: string | null, translate: typeof t): string | null {
  if (!value) {
    return null;
  }
  const computerTool = computerToolName(value);
  if (computerTool) {
    return translate(COMPUTER_TOOL_TITLE_KEYS[computerTool], { context: "computerTool" });
  }
  const mcpIdentifier = humanizeMcpToolIdentifier(value);
  if (mcpIdentifier) {
    return mcpIdentifier;
  }
  const normalized = value.replace(/[_-]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) {
    return null;
  }
  const dedupedTokens: string[] = [];
  for (const token of normalized.split(" ")) {
    if (dedupedTokens.at(-1)?.toLowerCase() === token.toLowerCase()) {
      continue;
    }
    dedupedTokens.push(token);
  }
  const collapsed = dedupedTokens.join(" ").trim();
  if (!collapsed) {
    return null;
  }
  const lowerCollapsed = collapsed.toLowerCase();
  if (lowerCollapsed === "read") {
    return translate("chat:detail_read", { context: "command" });
  }
  if (lowerCollapsed === "search" || lowerCollapsed === "find" || lowerCollapsed === "searched") {
    return translate("workspace:primaryActions_search");
  }
  const readable = /[_-]/.test(value) ? humanizeMcpToken(collapsed) : collapsed;
  return readable.length > 64 ? `${readable.slice(0, 61).trimEnd()}...` : readable;
}

function humanizeMcpToken(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) {
    return "";
  }

  return normalized
    .split(" ")
    .map((token) => {
      const lower = token.toLowerCase();
      if (lower === "mcp") return "MCP";
      if (token.toUpperCase() === token && token.length <= 5) return token;
      return `${lower.charAt(0).toUpperCase()}${lower.slice(1)}`;
    })
    .join(" ");
}

function extractToolDescriptorFromPayload(
  payload: Record<string, unknown> | null | undefined,
): string | null {
  if (!payload) {
    return null;
  }
  const mcpServerTool = extractMcpServerToolDescriptor(payload, 0);
  if (mcpServerTool) {
    return mcpServerTool;
  }
  const descriptorKeys = ["kind", "name", "tool", "tool_name", "toolName", "title"];
  const candidates: string[] = [];
  collectDescriptorCandidates(payload, descriptorKeys, candidates, 0);
  for (const candidate of candidates) {
    const normalized = candidate.trim();
    if (!normalized) {
      continue;
    }
    if (isGenericToolTitle(normalizeCompactToolLabel(normalized))) {
      continue;
    }
    return normalized;
  }
  return null;
}

function extractMcpServerToolDescriptor(value: unknown, depth: number): string | null {
  const pair = findMcpServerToolPair(value, depth);
  return pair ? humanizeMcpServerTool(pair.server, pair.tool) : null;
}

// Codex reports MCP calls as `{ server, tool }` somewhere inside the payload.
function findMcpServerToolPair(
  value: unknown,
  depth: number,
): { readonly server: string; readonly tool: string } | null {
  if (depth > 4 || !value || typeof value !== "object") {
    return null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = findMcpServerToolPair(entry, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return null;
  }

  const record = value as Record<string, unknown>;
  if (typeof record.server === "string" && typeof record.tool === "string") {
    return { server: record.server, tool: record.tool };
  }
  for (const nestedKey of [
    "item",
    "data",
    "event",
    "payload",
    "result",
    "input",
    "call",
    "invocation",
    "source",
  ]) {
    const nested = findMcpServerToolPair(record[nestedKey], depth + 1);
    if (nested) {
      return nested;
    }
  }
  return null;
}

/**
 * The MCP server behind a tool call: Claude names tools `mcp__<server>__<tool>`,
 * Codex reports a `{ server, tool }` pair in the payload. Null for other tools.
 */
export function extractMcpServerName(
  toolName: string | null | undefined,
  payload: unknown,
): string | null {
  const trimmed = toolName?.trim() ?? "";
  if (trimmed.startsWith("mcp__")) {
    const server = trimmed.split("__")[1]?.trim();
    if (server) return server;
  }
  const server = findMcpServerToolPair(payload, 0)?.server.trim();
  return server ? server : null;
}

function collectDescriptorCandidates(
  value: unknown,
  keys: ReadonlyArray<string>,
  target: string[],
  depth: number,
) {
  if (depth > 4 || target.length >= 24) {
    return;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) {
      target.push(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectDescriptorCandidates(entry, keys, target, depth + 1);
      if (target.length >= 24) {
        return;
      }
    }
    return;
  }
  if (!value || typeof value !== "object") {
    return;
  }

  const record = value as Record<string, unknown>;
  for (const key of keys) {
    if (typeof record[key] === "string") {
      const trimmed = (record[key] as string).trim();
      if (trimmed) {
        target.push(trimmed);
      }
    }
  }
  for (const nestedKey of ["item", "data", "event", "payload", "result", "input", "tool", "call"]) {
    if (nestedKey in record) {
      collectDescriptorCandidates(record[nestedKey], keys, target, depth + 1);
      if (target.length >= 24) {
        return;
      }
    }
  }
}

// Read-only inspection commands: file reads wear the file glyph, searches and
// finds the magnifier; listings and everything else keep the terminal icon.
// These sets are the single source of truth for both the command labels below
// and the icon decision.
const READ_FILE_COMMAND_TOOLS = new Set(["cat", "nl", "head", "tail", "sed", "less", "more"]);
const SEARCH_COMMAND_TOOLS = new Set(["rg", "grep", "ag", "ack"]);
const FIND_COMMAND_TOOLS = new Set(["find", "fd"]);
const LIST_COMMAND_TOOLS = new Set(["ls"]);

// Derives the compact command sentence shown inline while preserving the full command for hover/detail UI.
export function deriveReadableCommandDisplay(
  rawCommand: string,
  isRunning = false,
  translate: typeof t = t,
): ReadableCommandDisplay {
  const command = stripCommandDisplayWrappers(unwrapShellCommandIfPresent(rawCommand));
  const primaryCommand = firstShellCommandSegment(command);
  const [tool, args] = splitToolAndArgs(primaryCommand);

  if (READ_FILE_COMMAND_TOOLS.has(tool)) {
    return {
      verb: translate(isRunning ? "chat:reading" : "chat:detail_read", { context: "command" }),
      target: lastPathComponents(args, translate("common:file"), translate),
      fullCommand: rawCommand,
    };
  }
  if (SEARCH_COMMAND_TOOLS.has(tool)) {
    return {
      verb: translate(isRunning ? "chat:searching" : "chat:searched", { context: "command" }),
      target: searchSummary(args, translate),
      fullCommand: rawCommand,
    };
  }
  if (LIST_COMMAND_TOOLS.has(tool)) {
    return {
      verb: translate(isRunning ? "chat:listing" : "chat:listed", { context: "command" }),
      target: lastPathComponents(args, translate("workspace:directory"), translate),
      fullCommand: rawCommand,
    };
  }
  if (FIND_COMMAND_TOOLS.has(tool)) {
    return {
      verb: translate(isRunning ? "chat:finding" : "chat:found", { context: "command" }),
      target: findTarget(args, translate("chat:files"), translate),
      fullCommand: rawCommand,
    };
  }

  switch (tool) {
    case "mkdir":
      return {
        verb: translate(isRunning ? "chat:creating" : "settings:created", { context: "command" }),
        target: lastPathComponents(args, translate("workspace:directory"), translate),
        fullCommand: rawCommand,
      };
    case "rm":
      return {
        verb: translate(isRunning ? "chat:removing" : "chat:removed", { context: "command" }),
        target: lastPathComponents(args, translate("common:file"), translate),
        fullCommand: rawCommand,
      };
    case "cp":
    case "mv":
      return {
        verb: translate(
          isRunning
            ? tool === "cp"
              ? "chat:copying"
              : "chat:moving"
            : tool === "cp"
              ? "chat:theme_copied"
              : "chat:moved",
          { context: "command" },
        ),
        target: lastPathComponents(args, translate("common:file"), translate),
        fullCommand: rawCommand,
      };
    case "git":
      return humanizeGitCommand(args, rawCommand, isRunning, translate);
    case "node":
    case "bun":
    case "deno":
    case "python":
    case "python3":
    case "ruby":
    case "perl":
      return {
        verb: translate(isRunning ? "chat:runStatus_running" : "chat:ran", { context: "command" }),
        target: inlineScriptTarget(tool, command, args, translate) ?? compactInlineCommand(command),
        fullCommand: rawCommand,
      };
    case "osascript":
      return {
        verb: translate(isRunning ? "chat:runStatus_running" : "chat:ran", { context: "command" }),
        target: "AppleScript",
        fullCommand: rawCommand,
      };
    default:
      return {
        verb: translate(isRunning ? "chat:runStatus_running" : "chat:ran", { context: "command" }),
        target: compactInlineCommand(command),
        fullCommand: rawCommand,
      };
  }
}

function firstCommandExecutable(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  const match = /^(?:"([^"]+)"|'([^']+)'|(\S+))/u.exec(trimmed);
  const executable = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  return executable.split(/[\\/]/u).at(-1)?.toLowerCase() ?? "";
}

// The object half of a command row's sentence ("Searched <for foo in src>"),
// kept short enough to read inline. Shell wrappers that carry no meaning for a
// human (a full pwsh.exe path) collapse to the shell's friendly name.
export function deriveFriendlyCommandTarget(rawCommand: string): string {
  const executable = firstCommandExecutable(rawCommand);
  if (
    executable === "pwsh" ||
    executable === "pwsh.exe" ||
    executable === "powershell" ||
    executable === "powershell.exe"
  ) {
    return "PowerShell";
  }
  if (executable === "cmd" || executable === "cmd.exe") {
    return t("chat:commandPrompt");
  }

  const target = deriveReadableCommandDisplay(rawCommand).target.trim();
  return target.length <= 72 ? target : `${target.slice(0, 69).trimEnd()}…`;
}

// Classifies command rows for transcript glyphs after peeling away shell/env wrappers.
// This keeps `git -C`, `env ... gh`, and `/bin/zsh -lc "cd ... && git ..."` visually branded.
export function resolveCommandVisualKind(rawCommand: string): CommandVisualKind {
  if (deriveCommandReadTargets(rawCommand) !== null) {
    return "read";
  }
  const command = stripCommandDisplayWrappers(unwrapShellCommandIfPresent(rawCommand));
  const [tool] = splitToolAndArgs(firstShellCommandSegment(command));
  if (SEARCH_COMMAND_TOOLS.has(tool) || FIND_COMMAND_TOOLS.has(tool)) {
    return "search";
  }
  if (tool === "git") {
    return "git";
  }
  if (tool === "gh" || tool === "hub") {
    return "github";
  }
  return "terminal";
}

export function deriveInlineCommandCall(rawCommand: string): string {
  return stripCommandDisplayWrappers(unwrapShellCommandIfPresent(rawCommand));
}

// The command a row shows: what actually ran, minus the shell wrapper
// (`/bin/zsh -lc "…"`) and leading `cd <dir> &&` preambles. Pipes, chains and
// quoting stay verbatim, unlike `deriveInlineCommandCall`, which keeps only the
// first pipeline stage for classification.
export function deriveLiteralCommand(rawCommand: string): string {
  let value = rawCommand.trim();
  const lowered = value.toLowerCase();
  for (const prefix of SHELL_WRAPPER_PREFIXES) {
    if (!lowered.startsWith(prefix)) {
      continue;
    }
    value = value.slice(prefix.length).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }
    break;
  }
  return stripLeadingShellPreambles(value).replace(/\s+/g, " ").trim();
}

// Files a command only reads, or null when the command does anything else.
// A row may say "Read <file>" instead of the literal command only when that
// is the whole story: no pipes, chains, redirects or substitutions, and no
// in-place edit (`sed -i`).
export function deriveCommandReadTargets(rawCommand: string): string[] | null {
  const literal = deriveLiteralCommand(rawCommand);
  if (literal.length === 0 || hasUnquotedShellOperator(literal)) {
    return null;
  }
  const [tool, args] = splitToolAndArgs(stripCommandDisplayWrappers(literal));
  if (!READ_FILE_COMMAND_TOOLS.has(tool)) {
    return null;
  }
  const tokens = tokenizeCommandArgs(args);
  const files: string[] = [];
  let skipNext = false;
  let sedScriptPending = tool === "sed";
  let sedPrintOnly = false;
  for (const token of tokens) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      if (tool === "sed") {
        if (token === "-i" || token.startsWith("-i") || token.startsWith("--in-place")) {
          return null;
        }
        if (token === "-n" || token === "--quiet" || token === "--silent") {
          sedPrintOnly = true;
        }
        if (token === "-e" || token === "--expression") {
          sedScriptPending = false;
          skipNext = true;
        }
      }
      if ((tool === "head" || tool === "tail") && (token === "-n" || token === "-c")) {
        skipNext = true;
      }
      continue;
    }
    if (sedScriptPending) {
      sedScriptPending = false;
      continue;
    }
    files.push(compactPath(token));
  }
  if (tool === "sed" && !sedPrintOnly) {
    return null;
  }
  return files.length > 0 ? files : null;
}

const SHELL_WRAPPER_PREFIXES = [
  "/usr/bin/bash -lc ",
  "/usr/bin/bash -c ",
  "/bin/bash -lc ",
  "/bin/bash -c ",
  "/usr/bin/zsh -lc ",
  "/usr/bin/zsh -c ",
  "/bin/zsh -lc ",
  "/bin/zsh -c ",
  "/bin/sh -lc ",
  "/bin/sh -c ",
  "bash -lc ",
  "bash -c ",
  "zsh -lc ",
  "zsh -c ",
  "sh -lc ",
  "sh -c ",
];

// Pipes, chains, redirects, background jobs and substitutions outside quotes.
function hasUnquotedShellOperator(value: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "\\") {
      index += 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (
      char === "|" ||
      char === "&" ||
      char === ";" ||
      char === ">" ||
      char === "<" ||
      char === "`" ||
      (char === "$" && value[index + 1] === "(")
    ) {
      return true;
    }
  }
  return false;
}

function humanizeGitCommand(
  args: string,
  rawCommand: string,
  isRunning: boolean,
  translate: typeof t,
): ReadableCommandDisplay {
  const normalizedArgs = stripGitGlobalOptions(args);
  const subcommand = normalizedArgs.split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  switch (subcommand) {
    case "status":
      return {
        verb: translate(isRunning ? "chat:providerModelPicker_checking" : "chat:checked", {
          context: "command",
        }),
        target: "git status",
        fullCommand: rawCommand,
      };
    case "diff":
      return {
        verb: translate(isRunning ? "chat:comparing" : "chat:compared", { context: "command" }),
        target: translate("chat:changes"),
        fullCommand: rawCommand,
      };
    case "show":
      return {
        verb: translate(isRunning ? "chat:inspecting" : "chat:inspected", { context: "command" }),
        target: "commit",
        fullCommand: rawCommand,
      };
    case "log":
      return {
        verb: translate(isRunning ? "chat:reviewing" : "chat:reviewed", { context: "command" }),
        target: translate("chat:gitHistory"),
        fullCommand: rawCommand,
      };
    case "add":
      return {
        verb: translate(isRunning ? "chat:staging" : "git:gitPanel_staged", { context: "command" }),
        target: translate("chat:changes"),
        fullCommand: rawCommand,
      };
    case "commit":
      return {
        verb: translate(isRunning ? "chat:committing" : "chat:committed", { context: "command" }),
        target: translate("chat:changes"),
        fullCommand: rawCommand,
      };
    case "push":
      return {
        verb: translate(isRunning ? "chat:pushing" : "workspace:pushed", { context: "command" }),
        target: translate("chat:toRemote"),
        fullCommand: rawCommand,
      };
    case "pull":
      return {
        verb: translate(isRunning ? "chat:pulling" : "chat:pulled", { context: "command" }),
        target: translate("chat:fromRemote"),
        fullCommand: rawCommand,
      };
    case "checkout":
    case "switch":
      return {
        verb: translate(isRunning ? "chat:switchingTo" : "chat:switchedTo", { context: "command" }),
        target: checkoutTarget(args, translate),
        fullCommand: rawCommand,
      };
    default:
      return {
        verb: translate(isRunning ? "chat:runStatus_running" : "chat:ran", { context: "command" }),
        target: compactInlineCommand(`git ${normalizedArgs}`.trim()),
        fullCommand: rawCommand,
      };
  }
}

function stripGitGlobalOptions(args: string): string {
  const tokens = tokenizeCommandArgs(args);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token === "-C" || token === "-c" || token === "--git-dir" || token === "--work-tree") {
      index += 2;
      continue;
    }
    if (
      token.startsWith("-C") ||
      token.startsWith("-c") ||
      token.startsWith("--git-dir=") ||
      token.startsWith("--work-tree=")
    ) {
      index += 1;
      continue;
    }
    if (token.startsWith("--")) {
      index += 1;
      continue;
    }
    break;
  }
  return tokens.slice(index).join(" ");
}

function checkoutTarget(args: string, translate: typeof t): string {
  const branch = tokenizeCommandArgs(args).at(-1)?.trim();
  return branch ? branch : translate("common:branch");
}

function lastPathComponents(args: string, fallback: string, translate: typeof t): string {
  const tokens = tokenizeCommandArgs(args);
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index]!.replace(/^['"]|['"]$/g, "");
    if (!token || token.startsWith("-")) {
      continue;
    }
    return compactPath(token, true, translate);
  }
  return fallback;
}

function findTarget(args: string, fallback: string, translate: typeof t): string {
  const tokens = tokenizeCommandArgs(args);
  let skipNext = false;
  for (const token of tokens) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token.startsWith("-")) {
      if (
        token === "-maxdepth" ||
        token === "-mindepth" ||
        token === "-name" ||
        token === "-type" ||
        token === "-path"
      ) {
        skipNext = true;
      }
      continue;
    }
    return compactPath(token, true, translate);
  }
  return fallback;
}

function compactPath(path: string, localized = false, translate: typeof t = t): string {
  if (path === ".") {
    return localized ? translate("chat:currentDirectory") : "current directory";
  }
  if (path === "..") {
    return localized ? translate("chat:parentDirectory") : "parent directory";
  }
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return path;
  }
  return parts.slice(-2).join("/");
}

function compactInlineCommand(command: string): string {
  const normalized = command.replace(/\s+/g, " ").trim();
  if (normalized.length <= 140) {
    return normalized;
  }
  return `${normalized.slice(0, 137).trimEnd()}...`;
}

function firstShellCommandSegment(command: string): string {
  const chain = findShellChain(command);
  return chain ? command.slice(0, chain.operatorStart).trim() : command;
}

function inlineScriptTarget(
  tool: string,
  command: string,
  args: string,
  translate: typeof t,
): string | null {
  const normalizedTool = tool === "python3" ? "python" : tool;
  if (containsHeredoc(command) || hasInlineScriptFlag(args)) {
    return translate("chat:script", { tool: normalizedTool });
  }
  return null;
}

function containsHeredoc(command: string): boolean {
  return /(^|\s)<<-?\s*['"]?[A-Za-z0-9_]+/.test(command);
}

function hasInlineScriptFlag(args: string): boolean {
  const tokens = tokenizeCommandArgs(args);
  return tokens.some((token) => token === "-e" || token === "-c" || token.startsWith("-e="));
}

function searchSummary(args: string, translate: typeof t): string {
  const { pattern, path, directoryReference } = extractSearchPatternAndPath(args);
  const displayPath = directoryReference
    ? translate(path === "parent directory" ? "chat:parentDirectory" : "chat:currentDirectory")
    : path;
  if (pattern && path) {
    return translate("chat:forIn", { pattern, path: displayPath });
  }
  if (pattern) {
    return translate("chat:for", { pattern });
  }
  if (path) {
    return translate("chat:in", { path: displayPath });
  }
  return translate("chat:files");
}

function extractSearchPatternAndPath(args: string): {
  pattern: string | null;
  path: string | null;
  directoryReference: boolean;
} {
  const tokens = tokenizeCommandArgs(args);
  let pattern: string | null = null;
  let path: string | null = null;
  let directoryReference = false;
  let skipNext = false;

  for (const token of tokens) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (token.startsWith("-")) {
      if (
        token === "-t" ||
        token === "-g" ||
        token === "--type" ||
        token === "--glob" ||
        token === "--max-count"
      ) {
        skipNext = true;
      }
      continue;
    }
    if (!pattern) {
      const normalizedPattern = normalizeSearchPatternToken(token);
      if (!normalizedPattern) {
        const normalizedPath = normalizeSearchPathToken(token);
        if (normalizedPath && (!path || path === "current directory")) {
          path = normalizedPath;
          directoryReference = token.trim() === "." || token.trim() === "..";
        }
        continue;
      }
      pattern = normalizedPattern;
      continue;
    }
    if (!path || path === "current directory") {
      const normalizedPath = normalizeSearchPathToken(token);
      if (normalizedPath) {
        path = normalizedPath;
        directoryReference = token.trim() === "." || token.trim() === "..";
      }
      continue;
    }
  }

  if (pattern && path === "current directory" && looksLikeSearchPath(pattern)) {
    path = normalizeSearchPathToken(pattern);
    directoryReference = false;
    pattern = null;
  }

  return { pattern, path, directoryReference };
}

function normalizeSearchPatternToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    return null;
  }
  if (!/[a-z0-9]/i.test(trimmed)) {
    return null;
  }
  return trimmed.length > 30 ? `${trimmed.slice(0, 27)}...` : trimmed;
}

function normalizeSearchPathToken(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  return compactPath(trimmed);
}

function looksLikeSearchPath(token: string): boolean {
  return token.includes("/") || token.startsWith(".") || token.includes("\\");
}

function tokenizeCommandArgs(args: string): string[] {
  const tokens: string[] = [];
  let index = 0;

  while (index < args.length) {
    while (args[index] === " ") {
      index += 1;
    }
    if (index >= args.length) {
      break;
    }

    const quote = args[index];
    if (quote === '"' || quote === "'") {
      index += 1;
      let token = "";
      while (index < args.length && args[index] !== quote) {
        if (args[index] === "\\" && index + 1 < args.length) {
          token += args[index + 1];
          index += 2;
          continue;
        }
        token += args[index];
        index += 1;
      }
      if (args[index] === quote) {
        index += 1;
      }
      tokens.push(token);
      continue;
    }

    let token = "";
    while (index < args.length && args[index] !== " ") {
      token += args[index];
      index += 1;
    }
    if (token) {
      tokens.push(token);
    }
  }

  return tokens;
}

function splitToolAndArgs(command: string): [tool: string, args: string] {
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized) {
    return ["", ""];
  }
  const separator = normalized.indexOf(" ");
  if (separator === -1) {
    return [basenameOfPath(normalized).toLowerCase(), ""];
  }
  const tool = basenameOfPath(normalized.slice(0, separator)).toLowerCase();
  const args = normalized.slice(separator + 1).trim();
  return [tool, args];
}

function unwrapShellCommandIfPresent(rawCommand: string): string {
  let value = rawCommand.trim();
  if (!value) {
    return value;
  }

  const lowered = value.toLowerCase();
  for (const prefix of SHELL_WRAPPER_PREFIXES) {
    if (!lowered.startsWith(prefix)) {
      continue;
    }
    value = value.slice(prefix.length).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1).trim();
    }
    value = stripLeadingShellPreambles(value);
    break;
  }

  const pipeIndex = value.indexOf("|");
  if (pipeIndex > 0) {
    value = value.slice(0, pipeIndex).trim();
  }

  return value;
}

function stripLeadingShellPreambles(value: string): string {
  let current = value.trim();
  for (let attempts = 0; attempts < 4; attempts += 1) {
    const chain = findShellChain(current);
    if (!chain) {
      return current;
    }
    const head = current.slice(0, chain.operatorStart).trim();
    if (!isShellSetupPreamble(head)) {
      return current;
    }
    current = current.slice(chain.commandStart).trim();
  }
  return current;
}

function isShellSetupPreamble(value: string): boolean {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return false;
  }
  if (/^(?:builtin\s+)?cd\s+/.test(normalized)) {
    return true;
  }
  if (/^(?:source|\.)\s+/.test(normalized)) {
    return true;
  }
  if (/^set\s+[-+][A-Za-z]/.test(normalized)) {
    return true;
  }
  if (
    /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=[^\s]+(?:\s+[A-Za-z_][A-Za-z0-9_]*=[^\s]+)*$/.test(
      normalized,
    )
  ) {
    return true;
  }
  return false;
}

function findShellChain(value: string): { operatorStart: number; commandStart: number } | null {
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < value.length - 1; index += 1) {
    const char = value[index];
    if (char === "\\" && index + 1 < value.length) {
      index += 1;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    const next = value[index + 1];
    if (char === "&" && next === "&") {
      return { operatorStart: index, commandStart: index + 2 };
    }
    if (char === ";") {
      return { operatorStart: index, commandStart: index + 1 };
    }
  }

  return null;
}

function stripCommandDisplayWrappers(command: string): string {
  let current = command.replace(/\s+/g, " ").trim();
  for (let attempts = 0; attempts < 4; attempts += 1) {
    const [tool, args] = splitToolAndArgs(current);
    const next =
      tool === "env"
        ? stripEnvCommand(args)
        : tool === "timeout" || tool === "gtimeout"
          ? stripTimeoutCommand(args)
          : tool === "nice"
            ? stripNiceCommand(args)
            : tool === "arch"
              ? stripArchCommand(args)
              : tool === "command"
                ? args
                : null;
    if (!next || next === current) {
      return current;
    }
    current = next.trim();
  }
  return current;
}

function stripEnvCommand(args: string): string | null {
  const tokens = tokenizeCommandArgs(args);
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token === "--") {
      index += 1;
      break;
    }
    if (token === "-u" || token === "--unset" || token === "-C" || token === "--chdir") {
      index += 2;
      continue;
    }
    if (token.startsWith("--unset=") || token.startsWith("--chdir=")) {
      index += 1;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    break;
  }
  return index < tokens.length ? tokens.slice(index).join(" ") : null;
}

function stripTimeoutCommand(args: string): string | null {
  const tokens = tokenizeCommandArgs(args);
  let index = 0;
  while (index < tokens.length && tokens[index]?.startsWith("-")) {
    index += tokens[index] === "-s" || tokens[index] === "-k" ? 2 : 1;
  }
  if (index < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[index]!)) {
    index += 1;
  }
  return index < tokens.length ? tokens.slice(index).join(" ") : null;
}

function stripNiceCommand(args: string): string | null {
  const tokens = tokenizeCommandArgs(args);
  let index = 0;
  if (tokens[index] === "-n") {
    index += 2;
  } else {
    while (tokens[index]?.startsWith("-")) {
      index += 1;
    }
  }
  return index < tokens.length ? tokens.slice(index).join(" ") : null;
}

function stripArchCommand(args: string): string | null {
  const tokens = tokenizeCommandArgs(args);
  let index = 0;
  while (tokens[index]?.startsWith("-")) {
    index += 1;
  }
  return index < tokens.length ? tokens.slice(index).join(" ") : null;
}
