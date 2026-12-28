import { describeHotPathCompilation, type HotPathModule } from "../test/hotPathCompiler";

const HOT_PATH_MODULES: readonly HotPathModule[] = [
  {
    relativePath: "chat/useChatTranscriptScroll.ts",
    requiredFunction: "useChatTranscriptScroll",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatTimelineMessages.ts",
    requiredFunction: "useChatTimelineMessages",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatWorkLog.ts",
    requiredFunction: "useChatWorkLog",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatWorkspaceSelection.ts",
    requiredFunction: "useChatWorkspaceSelection",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatProjectScripts.ts",
    requiredFunction: "useChatProjectScripts",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useComposerAttachmentPersistence.ts",
    requiredFunction: "useComposerAttachmentPersistence",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/ChatComposerFooter.tsx",
    requiredFunction: "ChatComposerFooter",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useComposerDiscovery.ts",
    requiredFunction: "useComposerDiscovery",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useComposerReferences.ts",
    requiredFunction: "useComposerReferences",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/WorkflowRunCard.tsx",
    requiredFunction: "WorkflowRunCard",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatProviderModels.ts",
    requiredFunction: "useChatProviderModels",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatProviderStatus.ts",
    requiredFunction: "useChatProviderStatus",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatRuntimeModes.ts",
    requiredFunction: "useChatRuntimeModes",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatPendingInteractions.ts",
    requiredFunction: "useChatPendingInteractions",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatComposerDraft.ts",
    requiredFunction: "useChatComposerDraft",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatLocalDispatch.ts",
    requiredFunction: "useChatLocalDispatch",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatAutomationCreation.ts",
    requiredFunction: "useChatAutomationCreation",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatComposerEditing.ts",
    requiredFunction: "useChatComposerEditing",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatComposerCommands.ts",
    requiredFunction: "useChatComposerCommands",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatTurnSubmission.ts",
    requiredFunction: "useChatTurnSubmission",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatTurnFollowUps.ts",
    requiredFunction: "useChatTurnFollowUps",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatKeyboardShortcuts.ts",
    requiredFunction: "useChatKeyboardShortcuts",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatQueuedTurns.ts",
    requiredFunction: "useChatQueuedTurns",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useChatTurnExecution.ts",
    requiredFunction: "useChatTurnExecution",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/group/LibraryPanel.tsx",
    requiredFunction: "LibraryPanel",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/chatHeaderControls.tsx",
    requiredFunction: "SurfacePanelToggle",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/group/useGroupLibrary.ts",
    requiredFunction: "useGroupLibrary",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/group/libraryPanel.logic.ts",
    allowedBailouts: [],
    requiresCompileSuccess: false,
  },
  {
    relativePath: "chat/project/GroupOverview.tsx",
    requiredFunction: "GroupThreadsSection",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/project/groupOverview.logic.ts",
    allowedBailouts: [],
    requiresCompileSuccess: false,
  },
  {
    relativePath: "chat/group/GroupSettingsDialog.tsx",
    requiredFunction: "GroupSettingsDialog",
    allowedBailouts: [],
  },
  { relativePath: "Sidebar.tsx", requiredFunction: "Sidebar", allowedBailouts: [] },
  {
    relativePath: "SidebarProjectList.tsx",
    requiredFunction: "SidebarProjectList",
    allowedBailouts: [],
  },
  {
    relativePath: "ProjectSidebarIcon.tsx",
    requiredFunction: "ProjectSidebarIcon",
    allowedBailouts: [],
  },
  { relativePath: "hosts/WorkspaceProjects.tsx", allowedBailouts: [] },
  {
    relativePath: "SidebarGroupsSurface.tsx",
    requiredFunction: "SidebarGroupsSurface",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/MessagesTimeline.tsx",
    allowedBailouts: [],
  },
  {
    relativePath: "chat/useTimelineRows.ts",
    requiresCompileSuccess: false,
    allowedBailouts: ["useTimelineRows: Cannot access refs during render"],
  },
  { relativePath: "chat/TimelineWorkEntryRow.tsx", allowedBailouts: [] },
  { relativePath: "chat/InlineVisualFrame.tsx", allowedBailouts: [] },
  { relativePath: "chat/ChatTranscriptPane.tsx", allowedBailouts: [] },
  { relativePath: "chat/ComposerCommandMenu.tsx", allowedBailouts: [] },
  { relativePath: "chat/ComposerMenuPanel.tsx", allowedBailouts: [] },
  { relativePath: "chat/TraitsPicker.tsx", allowedBailouts: [] },
  { relativePath: "chat/ProjectPicker.tsx", allowedBailouts: [] },
  { relativePath: "ui/button.tsx", allowedBailouts: [] },
  { relativePath: "ThreadRunningSpinner.tsx", allowedBailouts: [] },
  { relativePath: "../lib/animationTimelineSync.ts", allowedBailouts: [] },
  { relativePath: "../hooks/useComposerSlashCommands.ts", allowedBailouts: [] },
  { relativePath: "../hooks/useLocalStorage.ts", allowedBailouts: [] },
  { relativePath: "../hooks/useSidebarThreadActions.ts", allowedBailouts: [] },
];

describeHotPathCompilation(import.meta.dirname, HOT_PATH_MODULES);
