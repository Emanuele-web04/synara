import { describeHotPathCompilation, type HotPathModule } from "../test/hotPathCompiler";

const HOT_PATH_MODULES: readonly HotPathModule[] = [
  {
    relativePath: "chat/useChatTranscriptScroll.ts",
    requiredFunction: "useChatTranscriptScroll",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatTimelineMessages.ts",
    requiredFunction: "useChatTimelineMessages",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatWorkLog.ts",
    requiredFunction: "useChatWorkLog",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatWorkspaceSelection.ts",
    requiredFunction: "useChatWorkspaceSelection",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatProjectScripts.ts",
    requiredFunction: "useChatProjectScripts",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useComposerAttachmentPersistence.ts",
    requiredFunction: "useComposerAttachmentPersistence",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/ChatComposerFooter.tsx",
    requiredFunction: "ChatComposerFooter",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useComposerDiscovery.ts",
    requiredFunction: "useComposerDiscovery",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useComposerReferences.ts",
    requiredFunction: "useComposerReferences",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/WorkflowRunCard.tsx",
    requiredFunction: "WorkflowRunCard",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatProviderModels.ts",
    requiredFunction: "useChatProviderModels",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatProviderStatus.ts",
    requiredFunction: "useChatProviderStatus",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatRuntimeModes.ts",
    requiredFunction: "useChatRuntimeModes",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatPendingInteractions.ts",
    requiredFunction: "useChatPendingInteractions",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatComposerDraft.ts",
    requiredFunction: "useChatComposerDraft",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatLocalDispatch.ts",
    requiredFunction: "useChatLocalDispatch",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatAutomationCreation.ts",
    requiredFunction: "useChatAutomationCreation",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatComposerEditing.ts",
    requiredFunction: "useChatComposerEditing",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatComposerCommands.ts",
    requiredFunction: "useChatComposerCommands",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatTurnSubmission.ts",
    requiredFunction: "useChatTurnSubmission",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatTurnFollowUps.ts",
    requiredFunction: "useChatTurnFollowUps",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatKeyboardShortcuts.ts",
    requiredFunction: "useChatKeyboardShortcuts",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatQueuedTurns.ts",
    requiredFunction: "useChatQueuedTurns",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useChatTurnExecution.ts",
    requiredFunction: "useChatTurnExecution",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/group/LibraryPanel.tsx",
    requiredFunction: "LibraryPanel",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/chatHeaderControls.tsx",
    requiredFunction: "SurfacePanelToggle",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/group/useGroupLibrary.ts",
    requiredFunction: "useGroupLibrary",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/group/libraryPanel.logic.ts",
    allowedBailoutReasons: [],
    requiresCompileSuccess: false,
  },
  {
    relativePath: "chat/project/GroupOverview.tsx",
    requiredFunction: "GroupThreadsSection",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/project/groupOverview.logic.ts",
    allowedBailoutReasons: [],
    requiresCompileSuccess: false,
  },
  {
    relativePath: "chat/group/GroupSettingsDialog.tsx",
    requiredFunction: "GroupSettingsDialog",
    allowedBailoutReasons: [],
  },
  { relativePath: "Sidebar.tsx", requiredFunction: "Sidebar", allowedBailoutReasons: [] },
  {
    relativePath: "SidebarProjectList.tsx",
    requiredFunction: "SidebarProjectList",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "ProjectSidebarIcon.tsx",
    requiredFunction: "ProjectSidebarIcon",
    allowedBailoutReasons: [],
  },
  { relativePath: "hosts/WorkspaceProjects.tsx", allowedBailoutReasons: [] },
  {
    relativePath: "SidebarGroupsSurface.tsx",
    requiredFunction: "SidebarGroupsSurface",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/MessagesTimeline.tsx",
    allowedBailoutReasons: [],
  },
  {
    relativePath: "chat/useTimelineRows.ts",
    requiresCompileSuccess: false,
    allowedBailoutReasons: ["Cannot access refs during render"],
  },
  { relativePath: "chat/TimelineWorkEntryRow.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/InlineVisualFrame.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/ChatTranscriptPane.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/ComposerCommandMenu.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/ComposerMenuPanel.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/TraitsPicker.tsx", allowedBailoutReasons: [] },
  { relativePath: "chat/ProjectPicker.tsx", allowedBailoutReasons: [] },
  { relativePath: "ui/button.tsx", allowedBailoutReasons: [] },
  { relativePath: "ThreadRunningSpinner.tsx", allowedBailoutReasons: [] },
  { relativePath: "../lib/animationTimelineSync.ts", allowedBailoutReasons: [] },
  { relativePath: "../hooks/useComposerSlashCommands.ts", allowedBailoutReasons: [] },
  { relativePath: "../hooks/useLocalStorage.ts", allowedBailoutReasons: [] },
  { relativePath: "../hooks/useSidebarThreadActions.ts", allowedBailoutReasons: [] },
];

describeHotPathCompilation(import.meta.dirname, HOT_PATH_MODULES);
