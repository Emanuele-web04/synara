import {
  BROWSER_TOOL_NAMES,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@synara/contracts";

/** Exact tool names owned by Synara's capability-gated Computer gateway. */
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
  // The cua-driver CDP browser family. Deliberately inside the Computer
  // namespace: these are the same capability (computer:control), the same
  // approval gate, and the same denial-card path as the desktop tools — they
  // merely dispatch over CDP rather than OS events. They must never collide
  // with the integrated `browser_*` surface, which is a different host.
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

/**
 * Accept only the canonical gateway name or the exact provider qualifications
 * used for Synara's reserved MCP server. A similarly named tool from another
 * MCP server must continue through the provider's ordinary permission policy.
 */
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

/**
 * Provider callbacks must carry Synara's namespace themselves. Bare canonical
 * names are safe only after a separate protocol field has proved the server
 * identity (for example Codex's `serverName`).
 */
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

/**
 * Namespace-insensitive matcher for Computer calls at the gateway boundary.
 *
 * A session that was never granted computer control must still surface the
 * denial card path when the model reaches for a Computer tool, or the attempt
 * dies as a silent tool error and the user never learns control is off.
 *
 * Gateway transport (all MCP providers): `makeAgentGatewayMcpTransport`
 * (`apps/server/src/agentGateway/mcpTransport.ts`) denies an unknown tool
 * name with `capability_denied` plus the denial hook only when
 * `isComputerToolName` matches. Wired in
 * `apps/server/src/agentGateway/Layers/AgentGateway.ts` as the catalog
 * membership test OR this family matcher, so a prefixed spelling from a
 * session that never saw the catalog —
 * `synara_computer_click`, `mcp__synara__computer_click` — still reaches
 * the denial hook and the card.
 *
 * Pi's native projection adds specialist forwarders only when its leased
 * catalog advertises Computer control. Disabled sessions carry no Computer
 * fallback schemas; stale calls reaching this boundary still receive the same
 * capability denial as other MCP clients.
 *
 * Entirely-unknown names (`computer_future_tool`, another server's
 * `mcp__other__computer_click`) must keep their current behavior — unknown
 * tools stay INVALID_PARAMS and foreign tools keep the provider's ordinary
 * permission policy — so this matcher accepts only exact owned names in any
 * of the three spellings, never prose around them.
 */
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

  // The display `title` is provider-composed text, not a tool name — a
  // request that only *renders* as a Synara computer call names no such tool
  // and must keep the ordinary permission path.
  return undefined;
}

/**
 * The `synara_*` catalog served by Synara's agent gateway: thread read/write,
 * project agent, automation, diagnostics, and review tools. Kept exact — a
 * look-alike MCP server (`synara_fs`, `synara_tools`) must never inherit the
 * auto-approve path the reserved `synara` server gets.
 */
const SYNARA_GATEWAY_OWNED_TOOL_NAMES = [
  // Thread read tools (threadReadTools.ts)
  "synara_context",
  "synara_capabilities",
  "synara_list_projects",
  "synara_list_threads",
  "synara_read_thread",
  "synara_wait_for_threads",
  // Kanban tools (kanbanTools.ts)
  "synara_read_kanban_board",
  "synara_read_kanban_card",
  "synara_create_kanban_task",
  "synara_create_kanban_draft",
  "synara_move_kanban_card",
  "synara_update_kanban_card",
  "synara_set_kanban_goal",
  "synara_delete_kanban_card",
  // To-do tools (todoTools.ts)
  "synara_create_todo",
  "synara_list_todos",
  "synara_update_todo",
  // Inline visuals (inlineVisualTools.ts; available in all builds)
  "synara_show_visual",
  // Inbox updates (inboxUpdateTools.ts; pre-release builds)
  "synara_inbox_update",
  // Private, thread-scoped artifacts. Publishing is exclusively an owner RPC.
  "synara_read_website",
  "synara_read_artifact",
  "synara_write_artifact",
  // Canvas (canvasLibraryTools.ts; Stable and Beta with Synara Pro)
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
  // Turn plan (turnPlanTools.ts; Claude sessions only)
  "synara_update_plan",
  // Thread write tools (Layers/AgentGateway.ts)
  "synara_create_threads",
  "synara_create_thread",
  "synara_send_message",
  "synara_interrupt_thread",
  "synara_set_thread_title",
  "synara_set_thread_pull_request",
  "synara_unlink_thread_pull_request",
  "synara_set_thread_archived",
  "synara_set_thread_goal",
  // Secret requests (secretTools.ts)
  "synara_request_secret",
  // Thread diagnostics (threadDiagnosticTools.ts)
  "synara_read_thread_activity",
  "synara_diagnose_thread",
  "synara_read_thread_events",
  "synara_read_thread_runtime_events",
  // Automations (automationTools.ts)
  "synara_create_automation",
  "synara_list_automations",
  "synara_view_automation",
  "synara_update_automation",
  "synara_update_automation_memory",
  "synara_cancel_automation",
  "synara_report_automation_result",
  // Project agent tools (projectAgentTools.ts)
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
  // Hub work tools (hubWorkGateway.ts): a coordinator's own queue, scoped server-side
  "synara_hub_list_work",
  "synara_hub_update_progress",
  "synara_hub_cancel_work",
  // SynMate tools (mateTools.ts; Beta, mate chats only)
  "synara_mates_list",
  "synara_mate_workspace",
  "synara_mate_request_pr",
  "synara_mate_delegate",
  "synara_mate_delegations",
  "synara_mate_propose",
  "synara_mate_suggest",
  "synara_mate_add_project",
  // Browser review tool (browserTools.ts)
  "synara_e2e_review",
  // Capability-gated device tools (deviceTools.ts — not in contracts)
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

/** Every tool name the agent gateway serves, from the shared catalogs. */
const SYNARA_GATEWAY_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>([
  ...SYNARA_GATEWAY_OWNED_TOOL_NAMES,
  ...SYNARA_COMPUTER_TOOL_NAMES,
  ...BROWSER_TOOL_NAMES,
]);

const SYNARA_MCP_QUALIFIED_PREFIX = "mcp__synara__";
const SYNARA_MCP_SERVER_PREFIX = "synara_";

/**
 * Any tool Synara's agent gateway serves under its reserved MCP server name —
 * the whole gateway catalog (thread, project, automation, diagnostics,
 * computer, browser, device). The session token is what authorizes each call
 * server-side, so providers that were granted the gateway may let these names
 * skip their own interactive permission prompt when the start input opts in
 * (`ProviderSessionStartInput.autoApproveSynaraTools`).
 *
 * Providers report MCP calls two ways, and both must pin the server identity:
 * Claude-style `mcp__synara__<tool>` matches on the exact `mcp__synara__`
 * prefix (a `synara_fs` server produces `mcp__synara_fs__*`, which fails it);
 * `<server>_<tool>` reports like OpenCode's `synara_computer_click` match only
 * when the name — or the part after the `synara_` server prefix — is in the
 * served catalog. A bare `synara_*` catalog name (`synara_list_threads`) also
 * matches because the name itself carries the namespace; capability families
 * (`computer_*`, `browser_*`, `device_*`) must arrive server-qualified.
 * Everything else keeps the ordinary permission path.
 */
export function isSynaraGatewayToolName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase();
  if (normalized.startsWith(SYNARA_MCP_QUALIFIED_PREFIX)) {
    // The `mcp__synara__` prefix pins the server, not the tool — only a real
    // catalog name after the prefix may take the auto-approve path, so a
    // look-alike tool name on the same server cannot ride it.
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

/**
 * Namespace-insensitive matcher across the fields a provider permission
 * prompt may report a tool name through — the direct name, or a tool-name
 * field nested in raw input / metadata the way some adapters deliver MCP
 * calls. The display `title` is deliberately not consulted: it is
 * presentational text the provider composes, so it can look like a gateway
 * name without one ever being called.
 */
export function isSynaraGatewayToolCall(input: {
  readonly name?: unknown;
  // Accepted for call-site shape compatibility but never consulted.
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

  // Devin ACP can omit rawInput entirely on reverse permission requests and
  // carry only its stable permission rule in `_meta`. The rule is still just a
  // claimed name, so it must pass the same exact-catalog check as any other
  // field; non-MCP rules such as `Exec(python3)` fail closed here.
  const permissionRule = recordString(input.metadata, "cognition.ai/permissionRule");
  if (permissionRule !== undefined) return isSynaraGatewayToolName(permissionRule);

  return false;
}

/**
 * Provider permission prompts are redundant for an active Synara Computer
 * capability: the gateway performs the authoritative task-scoped approval.
 * Plan mode and requests outside an active turn remain fail-closed.
 */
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
