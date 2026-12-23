import {
  BROWSER_TOOL_NAMES,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@synara/contracts";

export const SYNARA_COMPUTER_TOOL_NAMES = [
  "computer_activate_window",
  "computer_click",
  "computer_drag",
  "computer_get_accessibility_tree",
  "computer_get_cursor_position",
  "computer_get_screen_size",
  "computer_get_state",
  "computer_help",
  "computer_inspect",
  "computer_spaces",
  "computer_invoke_menu",
  "computer_kill_app",
  "computer_launch_app",
  "computer_list_apps",
  "computer_list_windows",
  "computer_move_cursor",
  "computer_paste",
  "computer_perform_action",
  "computer_press_key",
  "computer_read_clipboard",
  "computer_run",
  "computer_screenshot",
  "computer_scroll",
  "computer_select_text",
  "computer_set_app_visibility",
  "computer_set_value",
  "computer_set_window_frame",
  "computer_set_window_minimized",
  "computer_type_text",
  "computer_verify_state",
  "computer_wait",
  "computer_write_clipboard",
  "computer_zoom",
  "computer_browser_state",
  "computer_browser_prepare",
  "computer_browser_navigate",
  "computer_browser_click",
  "computer_browser_type",
  "computer_browser_dialog",
  "computer_browser_upload",
  "computer_browser_download",
  "computer_browser_pointer",
  "computer_browser_press",
] as const;

export type SynaraComputerToolName = (typeof SYNARA_COMPUTER_TOOL_NAMES)[number];

const SYNARA_COMPUTER_TOOL_NAME_SET = new Set<string>(SYNARA_COMPUTER_TOOL_NAMES);

function recordString(value: unknown, key: string): string | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = Reflect.get(value, key);
  return typeof candidate === "string" ? candidate : undefined;
}

export function canonicalSynaraComputerToolName(
  value: unknown,
): SynaraComputerToolName | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  const canonical = normalized.startsWith("mcp__synara__")
    ? normalized.slice("mcp__synara__".length)
    : normalized.startsWith("synara_")
      ? normalized.slice("synara_".length)
      : normalized;
  return SYNARA_COMPUTER_TOOL_NAME_SET.has(canonical)
    ? (canonical as SynaraComputerToolName)
    : undefined;
}

export function qualifiedSynaraComputerToolName(
  value: unknown,
): SynaraComputerToolName | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized.startsWith("mcp__synara__") && !normalized.startsWith("synara_")) {
    return undefined;
  }
  return canonicalSynaraComputerToolName(normalized);
}

export function isSynaraComputerToolFamilyName(value: unknown): boolean {
  return canonicalSynaraComputerToolName(value) !== undefined;
}

function firstRecordString(value: unknown, keys: ReadonlyArray<string>): string | undefined {
  for (const key of keys) {
    const candidate = recordString(value, key);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

export function computerToolNameFromProviderPermission(input: {
  readonly name?: unknown;
  readonly title?: unknown;
  readonly rawInput?: unknown;
  readonly metadata?: unknown;
}): SynaraComputerToolName | undefined {
  const explicitName = typeof input.name === "string" ? input.name : undefined;
  if (explicitName !== undefined) return qualifiedSynaraComputerToolName(explicitName);

  const rawToolName = firstRecordString(input.rawInput, ["_toolName", "toolName", "tool_name"]);
  if (rawToolName !== undefined) return qualifiedSynaraComputerToolName(rawToolName);

  const metadataToolName = firstRecordString(input.metadata, [
    "_toolName",
    "toolName",
    "tool_name",
  ]);
  if (metadataToolName !== undefined) return qualifiedSynaraComputerToolName(metadataToolName);

  return undefined;
}

const SYNARA_GATEWAY_OWNED_TOOL_NAMES = [
  "synara_context",
  "synara_capabilities",
  "synara_list_projects",
  "synara_list_threads",
  "synara_read_thread",
  "synara_wait_for_threads",
  "synara_read_kanban_board",
  "synara_read_kanban_card",
  "synara_create_kanban_task",
  "synara_create_kanban_draft",
  "synara_move_kanban_card",
  "synara_update_kanban_card",
  "synara_set_kanban_goal",
  "synara_delete_kanban_card",
  "synara_create_todo",
  "synara_list_todos",
  "synara_update_todo",
  "synara_show_visual",
  "synara_read_website",
  "synara_read_artifact",
  "synara_write_artifact",
  "synara_canvas_guide",
  "synara_list_canvases",
  "synara_create_canvas",
  "synara_open_canvas",
  "synara_read_canvas",
  "synara_create_canvas_folder",
  "synara_update_canvas",
  "synara_duplicate_canvas",
  "synara_update_canvas_pages",
  "synara_put_canvas_view",
  "synara_read_design_layers",
  "synara_find_design_layers",
  "synara_read_design_code",
  "synara_read_design_styles",
  "synara_read_canvas_selection",
  "synara_edit_design_layers",
  "synara_update_canvas_layout",
  "synara_screenshot_canvas",
  "synara_add_canvas_font",
  "synara_import_canvas_asset",
  "synara_list_canvas_comments",
  "synara_reply_canvas_comment",
  "synara_update_plan",
  "synara_create_threads",
  "synara_create_thread",
  "synara_send_message",
  "synara_interrupt_thread",
  "synara_set_thread_title",
  "synara_set_thread_pull_request",
  "synara_unlink_thread_pull_request",
  "synara_set_thread_archived",
  "synara_set_thread_goal",
  "synara_request_secret",
  "synara_read_thread_activity",
  "synara_diagnose_thread",
  "synara_read_thread_events",
  "synara_read_thread_runtime_events",
  "synara_create_automation",
  "synara_list_automations",
  "synara_view_automation",
  "synara_update_automation",
  "synara_update_automation_memory",
  "synara_cancel_automation",
  "synara_report_automation_result",
  "synara_project_context",
  "synara_project_forget",
  "synara_project_get_overview",
  "synara_project_library_add",
  "synara_project_library_list",
  "synara_project_link_repository",
  "synara_project_list_tasks",
  "synara_project_list_threads",
  "synara_project_read_document",
  "synara_project_remember",
  "synara_project_report_result",
  "synara_project_write_document",
  "synara_hub_list_work",
  "synara_hub_update_progress",
  "synara_hub_cancel_work",
  "synara_swarm_propose",
  "synara_swarm_status",
  "synara_swarm_control",
  "synara_swarm_report",
  "synara_mates_list",
  "synara_mate_workspace",
  "synara_mate_request_pr",
  "synara_mate_delegate",
  "synara_mate_delegations",
  "synara_mate_propose",
  "synara_mate_suggest",
  "synara_mate_add_project",
  "synara_e2e_review",
  "device_boot",
  "device_configure",
  "device_describe_ui",
  "device_install",
  "device_launch",
  "device_list",
  "device_logs",
  "device_open_url",
  "device_press_button",
  "device_screenshot",
  "device_scroll_to_element",
  "device_swipe",
  "device_tap",
  "device_type",
  "device_wait",
] as const;

const SYNARA_GATEWAY_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>([
  ...SYNARA_GATEWAY_OWNED_TOOL_NAMES,
  ...SYNARA_COMPUTER_TOOL_NAMES,
  ...BROWSER_TOOL_NAMES,
]);

const SYNARA_MCP_QUALIFIED_PREFIX = "mcp__synara__";
const SYNARA_MCP_SERVER_PREFIX = "synara_";

export function isSynaraGatewayToolName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  if (normalized.startsWith(SYNARA_MCP_QUALIFIED_PREFIX)) {
    return SYNARA_GATEWAY_TOOL_NAME_SET.has(normalized.slice(SYNARA_MCP_QUALIFIED_PREFIX.length));
  }
  if (SYNARA_GATEWAY_TOOL_NAME_SET.has(normalized)) {
    return normalized.startsWith(SYNARA_MCP_SERVER_PREFIX);
  }
  return (
    normalized.startsWith(SYNARA_MCP_SERVER_PREFIX) &&
    SYNARA_GATEWAY_TOOL_NAME_SET.has(normalized.slice(SYNARA_MCP_SERVER_PREFIX.length))
  );
}

export function isSynaraGatewayToolCall(input: {
  readonly name?: unknown;
  readonly title?: unknown;
  readonly rawInput?: unknown;
  readonly metadata?: unknown;
}): boolean {
  const explicitName = typeof input.name === "string" ? input.name : undefined;
  if (explicitName !== undefined) return isSynaraGatewayToolName(explicitName);

  const rawToolName = firstRecordString(input.rawInput, ["_toolName", "toolName", "tool_name"]);
  if (rawToolName !== undefined) return isSynaraGatewayToolName(rawToolName);

  const metadataToolName = firstRecordString(input.metadata, [
    "_toolName",
    "toolName",
    "tool_name",
  ]);
  if (metadataToolName !== undefined) return isSynaraGatewayToolName(metadataToolName);

  // Devin ACP can omit rawInput and carry only its permission rule in `_meta`; it is still a claimed name, so check it exactly.
  const permissionRule = recordString(input.metadata, "cognition.ai/permissionRule");
  if (permissionRule !== undefined) return isSynaraGatewayToolName(permissionRule);

  return false;
}

export function shouldAllowSynaraComputerProviderTool(input: {
  readonly computerControlEnabled: boolean;
  readonly activeTurn: boolean;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly permission: Parameters<typeof computerToolNameFromProviderPermission>[0];
}): boolean {
  return (
    input.computerControlEnabled &&
    input.activeTurn &&
    input.runtimeMode === "approval-required" &&
    input.interactionMode === "default" &&
    computerToolNameFromProviderPermission(input.permission) !== undefined
  );
}
