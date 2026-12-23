import {
  SPACE_JUMP_KEYBINDING_COMMANDS,
  STATIC_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  THREAD_TAB_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@synara/contracts";
import { NATIVE_EDITOR_ON } from "./betaFeatures";
import { canvasShortcutSheetRows } from "./components/canvas/editor/canvasShortcuts";
import { t } from "./i18n";
import { infinityGestureSheetRows, infinityShortcutSheetRows } from "./infinityShortcuts";
import { isMacPlatform } from "./lib/utils";
import { formatShortcutLabel, resolveKeybindingForCommand } from "./keybindings";
import { commandForProjectScript } from "./projectScripts";
import type { ProjectScript } from "./types";

export interface ShortcutSheetContext {
  terminalFocus: boolean;
  terminalOpen: boolean;
  terminalWorkspaceOpen: boolean;
  [key: string]: boolean;
}

export interface ShortcutSheetEntry {
  id: string;
  command: KeybindingCommand | null;
  binding: ResolvedKeybindingRule | null;
  label: string;
  description: string;
  shortcutLabel: string;
  /** One line under the label (what a gesture needs to work). */
  note?: string;
}

export interface ShortcutSheetSection {
  id: string;
  title: string;
  description: string;
  tone?: "default" | "muted";
  entries: ShortcutSheetEntry[];
}

interface BuildShortcutSheetSectionsOptions {
  keybindings: ResolvedKeybindingsConfig;
  projectScripts: ReadonlyArray<ProjectScript>;
  platform: string;
  context: ShortcutSheetContext;
  canvas?: boolean;
  /** List Synara Infinity's keys: only where Infinity is on. */
  infinity?: boolean;
}

interface ShortcutDefinition {
  command: KeybindingCommand | readonly KeybindingCommand[];
  label: string;
  description: string;
}

/** App commands that mean something of their own on the Infinity canvas, and what. */
const INFINITY_APP_COMMANDS: readonly (readonly [KeybindingCommand, string])[] = [
  ["chat.attention.next", "workspace:infinityShortcutNextAttention"],
  ["chat.new", "workspace:infinityShortcutNewPane"],
  ["space.next", "workspace:infinityShortcutNextDesktop"],
  ["space.previous", "workspace:infinityShortcutPreviousDesktop"],
];

const EFFORT_CYCLE_DEFINITION: ShortcutDefinition = {
  command: "model.effort.next",
  label: "Next model effort",
  description: "Cycle the model's available effort levels and briefly show the selected level.",
};

const SPACE_JUMP_DEFINITIONS: readonly ShortcutDefinition[] = Array.from(
  { length: 9 },
  (_, index) => ({
    command: `space.jump.${index + 1}` as KeybindingCommand,
    label: index === 0 ? "Jump to Void" : `Jump to space ${index + 1}`,
    description:
      index === 0
        ? "Switch straight to the Void tab of the space switcher."
        : "Switch straight to this tab of the space switcher.",
  }),
);

const THREAD_TAB_JUMP_DEFINITIONS: readonly ShortcutDefinition[] = Array.from(
  { length: 9 },
  (_, index) => ({
    command: `threadTab.jump.${index + 1}` as KeybindingCommand,
    label: `Jump to tab ${index + 1}`,
    description: "Switch straight to this open thread tab, counted from the left.",
  }),
);

// Registered with the OS by the desktop app, so it works while Synara is in the
// background. Listed only in Settings, where it can be changed or turned off.
const QUICK_CHAT_DEFINITION: ShortcutDefinition = {
  command: "quickChat.toggle",
  label: "Quick chat",
  description: "Open a floating prompt from any app to start a new chat.",
};

const AVAILABLE_NOW_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    command: "sidebar.addProject",
    label: "Add project",
    description: "Open the Create project dialog to import a local folder.",
  },
  {
    command: "sidebar.search",
    label: "Search projects and threads",
    description: "Open the sidebar search palette from anywhere in the app.",
  },
  {
    command: "sidebar.activity",
    label: "Toggle Activity",
    description: "Show or hide running tasks, completed work, and items that need attention.",
  },
  {
    command: "sidebar.importThread",
    label: "Import thread",
    description: "Bring an existing conversation into the current workspace.",
  },
  {
    command: "space.previous",
    label: "Previous space",
    description: "Switch to the previous project space and restore its last working context.",
  },
  {
    command: "space.next",
    label: "Next space",
    description: "Switch to the next project space and restore its last working context.",
  },
  ...SPACE_JUMP_DEFINITIONS,
  {
    command: "chat.new",
    label: "New thread",
    description: "Start a fresh thread in the current project, or the most recent one.",
  },
  {
    command: "chat.newLatestProject",
    label: "New thread in latest project",
    description: "Jump back into the most recently used project with a new thread.",
  },
  {
    command: ["chat.newChat", "chat.newLocal"],
    label: "New chat",
    description: "Open the empty chat landing view.",
  },
  {
    command: "chat.newTerminal",
    label: "New terminal thread",
    description: "Create a thread that opens directly into terminal mode.",
  },
  {
    command: "chat.newClaude",
    label: "New Claude thread",
    description: "Start a fresh thread with Claude selected.",
  },
  {
    command: "chat.newCodex",
    label: "New Codex thread",
    description: "Start a fresh thread with Codex selected.",
  },
  {
    command: "chat.newCursor",
    label: "New Cursor thread",
    description: "Start a fresh thread with Cursor selected.",
  },
  {
    command: "chat.split",
    label: "Split chat",
    description: "Open the current conversation in a second pane.",
  },
  {
    command: "view.recent.previous",
    label: "Previous recent view",
    description: "Cycle backward through recently opened primary views.",
  },
  {
    command: "view.recent.next",
    label: "Next recent view",
    description: "Cycle forward through recently opened primary views.",
  },
  {
    command: "modelPicker.toggle",
    label: "Model picker",
    description: "Open the composer provider and model picker.",
  },
  {
    command: "model.next",
    label: "Next model",
    description:
      "Cycle to the next model for the active provider (favorites first, then remaining models).",
  },
  {
    command: "model.previous",
    label: "Previous model",
    description:
      "Cycle to the previous model for the active provider (favorites first, then remaining models).",
  },
  EFFORT_CYCLE_DEFINITION,
  {
    command: "traitsPicker.toggle",
    label: "Reasoning picker",
    description: "Open the composer reasoning and trait controls.",
  },
  {
    command: "settings.usage",
    label: "Open usage settings",
    description: "Open Settings → Usage for provider quota and token totals.",
  },
  {
    command: "composer.focus.toggle",
    label: "Focus composer",
    description: "Focus or blur the chat prompt composer.",
  },
  {
    command: "chat.find",
    label: "Find in thread",
    description: "Search the current transcript and jump to each matching message.",
  },
  {
    command: "search.files",
    label: "Search files",
    description: "Open the workspace file-name search palette.",
  },
  {
    command: "search.content",
    label: "Search snippets",
    description: "Open the workspace content search palette across file snippets.",
  },
  {
    command: "terminal.toggle",
    label: "Toggle terminal",
    description: "Show or hide the terminal surface for the active thread.",
  },
  {
    command: "terminal.new",
    label: "Focus terminal",
    description: "Open or focus the terminal panel for this thread.",
  },
  {
    command: "terminal.close",
    label: "Close terminal",
    description: "Close the terminal session for this thread.",
  },
  {
    command: "diff.toggle",
    label: "Toggle diff",
    description: "Open or close the working tree diff panel.",
  },
  {
    command: "diff.change.next",
    label: "Next change",
    description: "Jump the diff viewport to the next changed file.",
  },
  {
    command: "diff.change.previous",
    label: "Previous change",
    description: "Jump the diff viewport to the previous changed file.",
  },
  {
    command: "sidechat.toggle",
    label: "Toggle side chat",
    description: "Open or hide a side chat beside the main conversation.",
  },
  {
    command: "rightDock.toggle",
    label: "Toggle right dock",
    description: "Show or hide the right dock with its last active pane.",
  },
  {
    command: "rightDock.terminal",
    label: "Terminal beside chat",
    description: "Open a terminal in the right dock beside the chat, or hide the dock.",
  },
  {
    command: "browser.toggle",
    label: "Toggle browser",
    description: "Reveal the built-in browser panel for the active thread.",
  },
  {
    command: "device.toggle",
    label: "Toggle iOS Simulator",
    description: "Reveal the iOS Simulator panel for the active thread. macOS servers only.",
  },
  {
    command: "thread.copyId",
    label: "Copy thread ID",
    description: "Copy the active thread's ID to the clipboard.",
  },
  {
    command: "thread.archive",
    label: "Archive thread",
    description: "Archive the active chat, with the same confirmation and undo as the thread menu.",
  },
  {
    command: "thread.snooze",
    label: "Snooze thread",
    description: "Open the snooze date and time picker for the active chat.",
  },
  {
    command: "thread.markUnread",
    label: "Mark thread unread",
    description: "Mark the active chat unread and restore its dismissed notification.",
  },
  {
    command: "chat.visible.previous",
    label: "Previous visible thread",
    description: "Cycle to the previous thread that is currently visible in the sidebar.",
  },
  {
    command: "chat.visible.next",
    label: "Next visible thread",
    description: "Cycle to the next thread that is currently visible in the sidebar.",
  },
  {
    command: "chat.attention.next",
    label: "Next chat needing attention",
    description:
      "Open the most urgent other chat: one waiting on you first, then unseen work, as Activity's Priority ranks them.",
  },
  {
    command: "threadTab.previous",
    label: "Previous tab",
    description: "Switch to the open thread tab on the left of the active one.",
  },
  {
    command: "threadTab.next",
    label: "Next tab",
    description: "Switch to the open thread tab on the right of the active one.",
  },
  {
    command: "threadTab.close",
    label: "Close tab",
    description: "Close the active open-thread tab, like a browser tab.",
  },
  ...THREAD_TAB_JUMP_DEFINITIONS,
  {
    command: "editor.openFavorite",
    label: "Open in favorite editor",
    description: "Send the current thread or workspace target to your preferred editor.",
  },
  {
    command: "git.commitAndPush",
    label: "Commit and push",
    description: "Commit pending changes and push the active thread's repo.",
  },
] as const;

const THREAD_JUMP_DEFINITIONS: readonly ShortcutDefinition[] = Array.from(
  { length: 9 },
  (_, index) => ({
    command: `thread.jump.${index + 1}` as KeybindingCommand,
    label: `Jump to visible thread ${index + 1}`,
    description: "Focus a visible thread directly from the sidebar number row.",
  }),
);

const WORKSPACE_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    command: "terminal.workspace.newFullWidth",
    label: "Open full-width terminal workspace",
    description: "Expand the active thread into the workspace terminal layout.",
  },
  {
    command: "terminal.workspace.terminal",
    label: "Focus terminal tab",
    description: "Switch the workspace to the terminal tab.",
  },
  {
    command: "terminal.workspace.chat",
    label: "Focus chat tab",
    description: "Switch the workspace back to the chat tab.",
  },
  {
    command: "terminal.workspace.closeActive",
    label: "Close active workspace panel",
    description: "Close the currently focused workspace panel or tab.",
  },
] as const;

const EDITOR_SAVE_DEFINITION: ShortcutDefinition = {
  command: "editor.file.save",
  label: "Save file",
  description: "Write the focused editor's unsaved changes back to disk.",
};

const CODE_EDITOR_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    command: "editor.commands",
    label: "Editor commands",
    description: "Open the editor command picker for the focused code editor.",
  },
  {
    command: "editor.rename",
    label: "Rename symbol",
    description: "Rename the symbol under the cursor across the workspace.",
  },
  {
    command: "editor.goToDefinition",
    label: "Go to definition",
    description: "Jump to the definition of the symbol under the cursor.",
  },
  {
    command: "editor.findReferences",
    label: "Find references",
    description: "List references to the symbol under the cursor.",
  },
  {
    command: "editor.goToSymbol",
    label: "Go to symbol in file",
    description: "Jump to a symbol in the open file.",
  },
  {
    command: "editor.goToLine",
    label: "Go to line",
    description: "Jump to a line, or line:column, in the open file.",
  },
  {
    command: "editor.problems",
    label: "Show problems",
    description: "List diagnostics for the open file.",
  },
  {
    command: "editor.quickFix",
    label: "Quick fix",
    description: "Show quick fixes and refactorings for the code at the cursor.",
  },
  {
    command: "editor.debug.start",
    label: "Start or continue debugging",
    description: "Launch the debugger for the open file, or continue a paused session.",
  },
  {
    command: "editor.debug.stop",
    label: "Stop debugging",
    description: "Stop the current debug session.",
  },
  {
    command: "editor.debug.toggleBreakpoint",
    label: "Toggle breakpoint",
    description: "Add or remove a breakpoint on the cursor line.",
  },
  {
    command: "editor.debug.stepOver",
    label: "Step over",
    description: "Run the next statement without entering calls.",
  },
  {
    command: "editor.debug.stepInto",
    label: "Step into",
    description: "Enter the next call.",
  },
  {
    command: "editor.debug.stepOut",
    label: "Step out",
    description: "Run until the current call returns.",
  },
] as const;

const SIDEBAR_TOGGLE_DEFINITION: ShortcutDefinition = {
  command: "sidebar.toggle",
  label: "Toggle sidebar",
  description: "Collapse or reveal the sidebar shell.",
};

export interface ShortcutEditorDefinition {
  id: string;
  label: string;
  description: string;
  commands: readonly KeybindingCommand[];
  members?: readonly ShortcutEditorDefinition[];
}

function singleCommandEditorDefinitions(
  definitions: ReadonlyArray<ShortcutDefinition>,
): ShortcutEditorDefinition[] {
  return definitions.map((definition) => {
    const commands = Array.isArray(definition.command) ? definition.command : [definition.command];
    return {
      id: commands[0] ?? definition.label,
      label: definition.label,
      description: definition.description,
      commands,
    };
  });
}

/**
 * Every built-in command in the order Settings → Keybindings lists it, bound or not.
 * The three 1–9 families come back as one definition each so the editor can show and
 * rebind them as a single shortcut.
 */
export function listShortcutEditorDefinitions(
  options: { quickChat?: boolean } = {},
): ShortcutEditorDefinition[] {
  const numberedFamilyCommands = new Set<KeybindingCommand>([
    ...SPACE_JUMP_KEYBINDING_COMMANDS,
    ...THREAD_TAB_JUMP_KEYBINDING_COMMANDS,
  ]);
  const definitions: ShortcutEditorDefinition[] = [
    ...singleCommandEditorDefinitions([SIDEBAR_TOGGLE_DEFINITION]),
    ...singleCommandEditorDefinitions(
      AVAILABLE_NOW_DEFINITIONS.filter(
        (definition) =>
          Array.isArray(definition.command) ||
          !numberedFamilyCommands.has(definition.command as KeybindingCommand),
      ),
    ),
    ...singleCommandEditorDefinitions([
      EDITOR_SAVE_DEFINITION,
      ...(NATIVE_EDITOR_ON ? CODE_EDITOR_DEFINITIONS : []),
    ]),
    ...singleCommandEditorDefinitions(WORKSPACE_DEFINITIONS),
    ...(options.quickChat ? singleCommandEditorDefinitions([QUICK_CHAT_DEFINITION]) : []),
    {
      id: "thread.jump",
      label: "Jump to visible thread 1–9",
      description: "Focus a visible thread directly from the sidebar number row.",
      commands: THREAD_JUMP_KEYBINDING_COMMANDS,
      members: singleCommandEditorDefinitions(THREAD_JUMP_DEFINITIONS),
    },
    {
      id: "space.jump",
      label: "Jump to space 1–9",
      description: "Switch straight to a tab of the space switcher. 1 is always Void.",
      commands: SPACE_JUMP_KEYBINDING_COMMANDS,
      members: singleCommandEditorDefinitions(SPACE_JUMP_DEFINITIONS),
    },
    {
      id: "threadTab.jump",
      label: "Jump to tab 1–9",
      description: "Switch straight to an open thread tab, counted from the left.",
      commands: THREAD_TAB_JUMP_KEYBINDING_COMMANDS,
      members: singleCommandEditorDefinitions(THREAD_TAB_JUMP_DEFINITIONS),
    },
  ];

  const covered = new Set(definitions.flatMap((definition) => definition.commands));
  // Keep editor commands aligned with the editing engine available on this host, and
  // leave out the quick chat shortcut where the desktop cannot register it.
  const hidden = new Set<KeybindingCommand>([
    ...(NATIVE_EDITOR_ON
      ? []
      : singleCommandEditorDefinitions(CODE_EDITOR_DEFINITIONS).flatMap((d) => d.commands)),
    ...(options.quickChat ? [] : [QUICK_CHAT_DEFINITION.command as KeybindingCommand]),
  ]);
  for (const command of STATIC_KEYBINDING_COMMANDS) {
    if (covered.has(command) || hidden.has(command) || command.startsWith("terminal.split")) {
      continue;
    }
    definitions.push({
      id: command,
      label: command,
      description: "Assign a shortcut to this built-in command.",
      commands: [command],
    });
  }
  return definitions;
}

function modSlashLabel(platform: string): string {
  return isMacPlatform(platform) ? "⌘/" : "Ctrl+/";
}

export function shortcutSheetCommandLabel(command: KeybindingCommand): string | null {
  for (const definitions of [
    [SIDEBAR_TOGGLE_DEFINITION],
    AVAILABLE_NOW_DEFINITIONS,
    CODE_EDITOR_DEFINITIONS,
    WORKSPACE_DEFINITIONS,
    THREAD_JUMP_DEFINITIONS,
    [QUICK_CHAT_DEFINITION],
  ]) {
    for (const definition of definitions) {
      const commands = Array.isArray(definition.command)
        ? definition.command
        : [definition.command];
      if (commands.includes(command)) return definition.label;
    }
  }
  return null;
}

function definitionToEntry(
  definition: ShortcutDefinition,
  keybindings: ResolvedKeybindingsConfig,
  platform: string,
  context: ShortcutSheetContext,
): ShortcutSheetEntry | null {
  const commands = Array.isArray(definition.command) ? definition.command : [definition.command];
  const binding = commands.reduce<ResolvedKeybindingRule | null>(
    (resolved, command) =>
      resolved ?? resolveKeybindingForCommand(keybindings, command, { platform, context }),
    null,
  );
  if (!binding) return null;
  return {
    id: binding.command,
    command: binding.command,
    binding,
    label: definition.label,
    description: definition.description,
    shortcutLabel: formatShortcutLabel(binding.shortcut, platform),
  };
}

function definitionsToEntries(
  definitions: ReadonlyArray<ShortcutDefinition>,
  keybindings: ResolvedKeybindingsConfig,
  platform: string,
  context: ShortcutSheetContext,
): ShortcutSheetEntry[] {
  return definitions
    .map((definition) => definitionToEntry(definition, keybindings, platform, context))
    .filter((entry): entry is ShortcutSheetEntry => entry !== null);
}

export function buildShortcutSheetSections(
  options: BuildShortcutSheetSectionsOptions,
): ShortcutSheetSection[] {
  const sections: ShortcutSheetSection[] = [];

  const currentEntries: ShortcutSheetEntry[] = [
    {
      id: "shortcuts.show",
      command: null,
      binding: null,
      label: "Show keybindings",
      description: "Open this sheet from anywhere without leaving your current context.",
      shortcutLabel: modSlashLabel(options.platform),
    },
    ...definitionsToEntries(
      AVAILABLE_NOW_DEFINITIONS,
      options.keybindings,
      options.platform,
      options.context,
    ),
  ];

  const sidebarToggle = definitionToEntry(
    SIDEBAR_TOGGLE_DEFINITION,
    options.keybindings,
    options.platform,
    options.context,
  );
  if (sidebarToggle) {
    currentEntries.splice(1, 0, sidebarToggle);
  }

  const currentNavigationEntries = options.context.terminalWorkspaceOpen
    ? definitionsToEntries(
        WORKSPACE_DEFINITIONS,
        options.keybindings,
        options.platform,
        options.context,
      )
    : definitionsToEntries(
        THREAD_JUMP_DEFINITIONS,
        options.keybindings,
        options.platform,
        options.context,
      );

  sections.push({
    id: "available-now",
    title: "Available now",
    description: options.context.terminalWorkspaceOpen
      ? "These reflect the active workspace-terminal context."
      : "These reflect the current chat and sidebar context.",
    entries: [...currentEntries, ...currentNavigationEntries],
  });

  const alternateContext: ShortcutSheetContext = options.context.terminalWorkspaceOpen
    ? { ...options.context, terminalWorkspaceOpen: false }
    : {
        ...options.context,
        terminalOpen: true,
        terminalWorkspaceOpen: true,
      };
  const alternateDefinitions = options.context.terminalWorkspaceOpen
    ? THREAD_JUMP_DEFINITIONS
    : WORKSPACE_DEFINITIONS;
  const alternateEntries = definitionsToEntries(
    alternateDefinitions,
    options.keybindings,
    options.platform,
    alternateContext,
  );
  if (alternateEntries.length > 0) {
    sections.push({
      id: "alternate-context",
      title: options.context.terminalWorkspaceOpen ? "Outside workspace mode" : "In workspace mode",
      description: options.context.terminalWorkspaceOpen
        ? "Number-row jumps return when the terminal workspace is closed."
        : "These bindings take over when the terminal switches into workspace mode.",
      tone: "muted",
      entries: alternateEntries,
    });
  }

  const projectScriptEntries = options.projectScripts
    .map<ShortcutSheetEntry | null>((script) => {
      const command = commandForProjectScript(script.id);
      const binding = resolveKeybindingForCommand(options.keybindings, command, {
        platform: options.platform,
      });
      if (!binding) return null;
      return {
        id: script.id,
        command,
        binding,
        label: script.runOnWorktreeCreate ? `${script.name} setup script` : script.name,
        description: script.runOnWorktreeCreate
          ? "Run the project setup script directly from the keyboard."
          : "Run this project script without opening the scripts menu.",
        shortcutLabel: formatShortcutLabel(binding.shortcut, options.platform),
      };
    })
    .filter((entry): entry is ShortcutSheetEntry => entry !== null);

  if (projectScriptEntries.length > 0) {
    sections.push({
      id: "project-scripts",
      title: "Project scripts",
      description: "Custom shortcuts defined for the active project's scripts.",
      entries: projectScriptEntries,
    });
  }

  const codeEditorEntries = definitionsToEntries(
    [EDITOR_SAVE_DEFINITION, ...(NATIVE_EDITOR_ON ? CODE_EDITOR_DEFINITIONS : [])],
    options.keybindings,
    options.platform,
    { ...options.context, terminalFocus: false, editorFocus: true },
  );
  if (codeEditorEntries.length > 0) {
    sections.push({
      id: "code-editor",
      title: "Code editor",
      description: "Available while a code editor has focus.",
      tone: "muted",
      entries: codeEditorEntries,
    });
  }

  if (!currentEntries.some((entry) => entry.command === EFFORT_CYCLE_DEFINITION.command)) {
    const composerEntries = definitionsToEntries(
      [EFFORT_CYCLE_DEFINITION],
      options.keybindings,
      options.platform,
      { ...options.context, composerFocus: true, terminalFocus: false },
    );
    if (composerEntries.length > 0) {
      sections.push({
        id: "composer-context",
        title: "In composer",
        description: "Available while the prompt composer or its effort picker has focus.",
        tone: "muted",
        entries: composerEntries,
      });
    }
  }

  if (options.canvas === true) {
    sections.push({
      id: "canvas",
      title: t("workspace:canvasShortcutsSection"),
      description: t("workspace:canvasShortcutsSectionDescription"),
      tone: "muted",
      entries: canvasShortcutSheetRows(options.platform).map((row) => ({
        id: row.id,
        command: null,
        binding: null,
        label: t(row.label),
        description: "",
        shortcutLabel: row.shortcutLabel,
      })),
    });
  }

  // Infinity's canvas keys (its own rules, so the sheet cannot drift from them), then the app
  // commands the canvas gives a meaning of its own while it is open.
  if (options.infinity === true) {
    const appEntries = INFINITY_APP_COMMANDS.map(([command, label]) =>
      definitionToEntry(
        { command, label: t(label), description: "" },
        options.keybindings,
        options.platform,
        options.context,
      ),
    ).flatMap((entry) => (entry ? [{ ...entry, id: `infinity:${entry.id}` }] : []));
    sections.push({
      id: "infinity",
      title: t("workspace:infinityShortcutsSection"),
      description: t("workspace:infinityShortcutsSectionDescription"),
      tone: "muted",
      entries: [
        ...infinityShortcutSheetRows(options.platform).map((row) => ({
          id: row.id,
          command: null,
          binding: null,
          label: t(row.label),
          description: "",
          shortcutLabel: row.shortcutLabel,
        })),
        ...appEntries,
        ...infinityGestureSheetRows(options.platform).map((row): ShortcutSheetEntry => {
          const entry: ShortcutSheetEntry = {
            id: row.id,
            command: null,
            binding: null,
            label: t(row.label),
            description: "",
            shortcutLabel: t(row.gesture),
          };
          if (row.note) entry.note = t(row.note);
          return entry;
        }),
      ],
    });
  }

  return sections;
}

function shortcutSheetEntryMatchesQuery(entry: ShortcutSheetEntry, needle: string): boolean {
  return (
    entry.label.toLowerCase().includes(needle) ||
    entry.description.toLowerCase().includes(needle) ||
    (entry.note?.toLowerCase().includes(needle) ?? false) ||
    entry.shortcutLabel.toLowerCase().includes(needle)
  );
}

export function filterShortcutSheetSections(
  sections: ShortcutSheetSection[],
  query: string,
): ShortcutSheetSection[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return sections;
  return sections
    .map((section) => ({
      ...section,
      entries: section.entries.filter((entry) => shortcutSheetEntryMatchesQuery(entry, trimmed)),
    }))
    .filter((section) => section.entries.length > 0);
}
