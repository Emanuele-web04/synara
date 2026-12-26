import { inboxChatOpens } from "~/chatRecaps/chatRecapsStore";
import { isElectron } from "~/env";
import { isNotchIslandAvailable } from "~/hooks/useDesktopNotchIsland";
import { rankProviderDiscoveryItems } from "~/lib/providerDiscovery";
import { providerAccountQualifiedLabel } from "~/lib/providerInstancePresentation";
import { getNavigatorPlatform, isLinuxPlatform, isWindowsPlatform } from "~/lib/utils";
import { i18n, t } from "~/i18n";
import { isQuickChatShortcutAvailable } from "~/quickChatSurface";
import {
  GENERATED_SETTINGS_SEARCH_ROWS,
  type GeneratedSettingsSearchRow,
} from "./settingsSearchRows.generated";
import {
  isSettingsSectionAvailable,
  providerAccountAnchorId,
  SETTINGS_NAV_ITEMS,
  SETTINGS_TARGETS,
  type SettingsSectionId,
} from "./settingsNavigation";

export interface SettingsSearchEntry {
  id: string;
  section: SettingsSectionId;
  title: string;
  keywords: readonly string[];
  description?: string;
  target?: string | null;
  applies?: (context: SettingsSearchContext) => boolean;
  literal?: boolean;
}

export interface SettingsSearchAccount {
  readonly instanceId: string;
  readonly label: string;
  readonly providerLabel: string;
  readonly identity: string | null;
}

export interface SettingsSearchContext {
  readonly accounts?: ReadonlyArray<SettingsSearchAccount> | undefined;
  readonly keepAwakeAvailable?: boolean;
}

const DEFAULT_SETTINGS_SEARCH_CONTEXT: SettingsSearchContext = {};

export function settingsSearchEntryTarget(entry: SettingsSearchEntry): string | null {
  return entry.target ?? null;
}

function entryText(entry: SettingsSearchEntry, value: string, lng?: string): string {
  if (entry.literal) return value;
  return lng ? i18n.t(value, { lng }) : t(value);
}

export function settingsSearchEntryDescription(entry: SettingsSearchEntry): string {
  if (entry.literal) return entry.keywords.join(" ");
  return t(entry.description ?? entry.keywords.at(-1) ?? "");
}

export function settingsSearchEntryTitle(entry: SettingsSearchEntry): string {
  return entryText(entry, entry.title);
}

function accountSearchEntries(
  accounts: ReadonlyArray<SettingsSearchAccount>,
): SettingsSearchEntry[] {
  return accounts.map((account) => ({
    id: `accounts:account:${account.instanceId}`,
    section: "accounts",
    title: providerAccountQualifiedLabel(account.providerLabel, account.label),
    keywords: [account.identity ?? "", account.providerLabel].filter(Boolean),
    target: providerAccountAnchorId(account.instanceId),
    literal: true,
  }));
}

export const ROW_EXTRA_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  "setting-default-provider": [
    "settings:chooseTheProviderUsedForNewChatsAgentCodex",
    "default provider default agent default account",
  ],
  "setting-new-threads": ["settings:pickTheDefaultWorkspaceModeForNewlyCreatedDraft2"],
  "setting-fetch-before-creating-worktree": ["pull update sync origin main base branch upstream"],
  "setting-delete-worktree-on-archive": ["settings:afterArchiveSUndoPeriodRemoveACleanWorktree2"],
  "setting-move-sent-messages-to-top": ["settings:moveEachSentMessageToTheTopOfThe2"],
  "setting-thread-tabs": ["settings:showOpenThreadsAsTabsInTheChatHeader3"],
  "setting-welcome-tour": ["settings:replayTheFirstRunSetupFeatureTourProviderSelection2"],
  "setting-project-order": ["settings:controlsHowProjectsAreArrangedInTheMainSidebar2"],
  "setting-thread-order": ["settings:controlsHowThreadsAreArrangedInsideEachProjectIn2"],
  "setting-working-and-unread-on-top": [
    "settings:withRecentlyActiveOrderMoveWorkingAndUnreadThreads",
  ],
  "setting-chats": ["settings:showTheStandaloneChatsListInTheSidebarFooter2"],
  "setting-hubs": ["settings:showTheHubsTabInTheSidebarSwitcherSidebar"],
  "setting-automation-runs": ["settings:showTheThreadEachStandaloneAutomationRunCreatesIn"],
  "setting-open-by-default": ["settings:openTheChatEnvironmentPanelAutomaticallyOnNormalThreads"],
  "setting-subagents": ["settings:showACompactSummaryOfTheChatSSubagents2"],
  "setting-repository": ["settings:showTheGitHubRepositoryLinkInTheChatEnvironment"],
  "setting-pull-request": ["settings:showTheOpenPullRequestCIChecksAndReview"],
  "setting-editor": ["settings:showTheEditorSectionInAppEditorViewAnd"],
  "setting-ascii-background": ["settings:asciiBackgroundSearch"],
  "setting-app-icon": ["settings:chooseTheIconSynaraUsesInTheDockOr2"],
  "setting-use-custom-title-bar": [
    "settings:framelessWindowSystemTitleBarWindowsLinuxCaptionControls",
  ],
  "setting-rounded-window-corners": ["settings:roundedWindowCornersSearch"],
  "setting-use-system-ui-font": ["settings:useTheOperatingSystemInterfaceFontThroughoutSynara"],
  "setting-ui-density": ["settings:controlSpacingInTheSidebarComposerChatGuttersAnd2"],
  "setting-chat-width": ["settings:controlHowWideTheChatColumnGrowsSoTables"],
  "setting-base-font-size": ["settings:adjustTheAppTextBaseInPixelsChatAnd"],
  "setting-terminal-font": ["settings:typeAnyMonospaceFontInstalledOnThisDeviceE"],
  "setting-time-format": ["settings:systemDefaultFollowsYourBrowserOrOSClockPreference2"],
  "setting-activity-toasts": ["settings:showAnInAppToastWhenAChatOr2"],
  "setting-desktop-notifications": ["settings:showAnOSNotificationWhenAChatOrManaged2"],
  "setting-wait-for-subagents": ["settings:alertOnceTheAgentAndAllOfItsBackground2"],
  "setting-notch-island": ["settings:notchIslandKeywords", "settings:notchIslandDescription"],
  "setting-enable-appsnap": ["settings:captureTheFrontmostMacOSAppWindowWithAConfigurable"],
  "setting-quick-chat-pointing": ["settings:quickChatPointingKeywords"],
  "setting-shortcut": ["settings:pressTheLeftAndRightOptionKeysAtThe"],
  "setting-destination": ["settings:snapsJoinTheTaskYouInteractedWithInThe"],
  "setting-capture-sound": ["settings:playAShortShutterCueWhenAWindowIs2"],
  "setting-preview": ["settings:showTheInChatComputerPreviewTheFirstTime"],
  "setting-cursor-colors": ["settings:theAgentPointerSColorsYourThemeAccentByDefault"],
  "setting-side-chat-expiry": ["settings:expireASideChatAfterItSitsIdleFor"],
  "setting-thread-title-max-words": ["settings:autoGeneratedThreadTitlesUseAtMostThisMany2"],
  "setting-follow-up-behavior": ["settings:chooseWhetherMessagesSentDuringAnActiveTurnWait"],
  "setting-enter-while-dictating": ["settings:chooseWhatEnterDoesWhileAVoiceNoteIs2"],
  "setting-assistant-output": ["settings:showTokenByTokenOutputWhileAResponseIs2"],
  "setting-fold-finished-turns": ["settings:hideAFinishedTurnSToolCallsAndIntermediate"],
  "setting-effort-slider": ["settings:showReasoningEffortAsASliderInTheComposer"],
  "setting-effort-bars": ["settings:effortBarsSearchKeywords"],
  "setting-composer-suggestions": ["settings:showAPredictedNextMessageInTheEmptyComposerAfter"],
  "setting-automatically-open-simulator": [
    "settings:disableAutomaticIOSSimulatorDevicePaneOpeningUseSimulator",
  ],
  "setting-open-pull-requests-and-issues": ["settings:chooseWhereGitHubLinksInChatsOpenBuiltIn"],
  "setting-pull-request-diff-colors": ["settings:showAdditionsInGreenAndDeletionsInRedIn2"],
  "setting-include-fork-upstreams": ["settings:alsoListPullRequestsAndIssuesFromEachProject2"],
  "setting-diff-layout": ["settings:defaultStackedSplitReviewPanelSideBySideUnified"],
  "setting-diff-line-wrapping": ["settings:setTheDefaultWrapStateWhenTheDiffPanel"],
  "setting-delete-confirmation": ["settings:askBeforeDeletingAThreadAndItsChatHistory2"],
  "setting-archive-confirmation": ["settings:askBeforeArchivingAThreadSafetyConfirm"],
  "setting-terminal-close-confirmation": ["settings:askBeforeClosingATerminalTabAndClearingIts2"],
  "setting-keybindings": ["settings:openThePersistedKeybindingsJsonFileToEditAdvanced2"],
  "setting-source-control-writing-style": [
    "settings:repositoryConventionsConventionalCommitsCustomInstructionsCommitMessagesPR",
  ],
  "setting-synara-attribution": ["settings:addsCreatedWithSynaraToTheEndOfPullRequests2"],
  "setting-saved-model-slugs": ["settings:addCustomModelSlugsForSupportedProvidersCustomModel"],
  "setting-keep-synara-responsive": [
    "settings:lowerAgentCPUSchedulingPriorityPerformanceLoadNiceResponsiveness",
  ],
  "setting-automatic-cli-update-checks": ["settings:checkCodexClaudeAndOtherProviderCLIsForNewer2"],
  "setting-provider-updates": ["settings:updateInstalledProviderToolsThatSynaraCanSafelyUpdate"],
  "setting-version": ["settings:currentApplicationVersionAbout"],
  "setting-app-tour": ["settings:appTourKeywords"],
  "setting-release-history": ["settings:aRunningLogOfEveryUpdateNewestFirstChangelog"],
  "setting-keep-computer-awake": ["settings:caffeinateSleepMacOSPreventSleepKeepAwakeAgentWorking"],
  "setting-stay-awake-for-remote-access": [
    "Keep the Mac awake while plugged in and remote access is on. prevent sleep power battery",
  ],
};

const quickChatOffered = () => isQuickChatShortcutAvailable(getNavigatorPlatform());

export const ROW_APPLIES: Readonly<Record<string, (context: SettingsSearchContext) => boolean>> = {
  "setting-app-icon": () => isElectron,
  "setting-notch-island": () => isNotchIslandAvailable(),
  "setting-use-custom-title-bar": () => {
    const platform = getNavigatorPlatform();
    return isElectron && (isWindowsPlatform(platform) || isLinuxPlatform(platform));
  },
  "setting-keep-computer-awake": ({ keepAwakeAvailable }) => keepAwakeAvailable === true,
  "setting-ask-before-quitting": () =>
    typeof window !== "undefined" && Boolean(window.desktopBridge),
  // Only the desktop app can keep the machine awake for remote access.
  "setting-stay-awake-for-remote-access": () =>
    typeof window !== "undefined" && Boolean(window.desktopBridge?.keepAwake),
  "setting-inbox-chat-recaps": () => inboxChatOpens(),
  "setting-quick-chat-shortcut": quickChatOffered,
  "setting-quick-chat-pointing": quickChatOffered,
  "setting-quick-chat-private-apps": quickChatOffered,
};

function generatedRowEntry(row: GeneratedSettingsSearchRow): SettingsSearchEntry {
  const applies = ROW_APPLIES[row.target];
  return {
    id: `${row.section}:${row.target.replace(/^setting-/, "")}`,
    section: row.section,
    title: row.title,
    keywords: [...(ROW_EXTRA_KEYWORDS[row.target] ?? []), row.description].filter(
      (value) => value.length > 0,
    ),
    ...(row.description ? { description: row.description } : {}),
    target: row.target,
    ...(applies ? { applies } : {}),
  };
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: "accounts:accounts",
    section: "accounts",
    title: "settings:nav_accounts",
    keywords: ["settings:accounts_searchKeywords"],
    target: null,
  },
  {
    id: "accounts:add-account",
    section: "accounts",
    title: "settings:addAccount",
    keywords: ["settings:accounts_addAccountKeywords"],
    target: null,
  },

  ...GENERATED_SETTINGS_SEARCH_ROWS.map(generatedRowEntry),

  {
    id: "shortcuts:shortcuts",
    section: "shortcuts",
    title: "settings:nav_keyboardShortcuts",
    keywords: ["common:advanced_keybindings"],
    target: null,
  },
  {
    target: "setting-providers",
    id: "providers:agents",
    section: "providers",
    title: "settings:providers_agentsList",
    description: "settings:chooseVisibleCodingAgentsAndManageTheirInstalledCLI",
    keywords: [
      "settings:allowBackgroundChecksAndNewTurnsEnablingAProvider",
      "settings:showOrHideInstalledProvidersInThePickerAnd",
      "settings:reviewProviderVersionsAndUpdateToolsBinaryOverridesPath",
      "enabled providers available CLIs installed CLIs picker order",
    ],
  },
  {
    id: "privacy:share-product-analytics",
    section: "privacy",
    title: "settings:productAnalyticsShareTitle",
    keywords: ["Privacy consent anonymous statistics collection tracking performance Cloudflare"],
  },
  {
    target: "setting-theme",
    id: "appearance:theme",
    section: "appearance",
    title: "onboarding:changed_theme",
    keywords: ["settings:chooseHowSynaraLooksAcrossTheAppDarkLight"],
  },
  {
    id: "appsnap:permissions",
    section: "appsnap",
    title: "settings:permissionStatus",
    keywords: ["settings:inputMonitoringAndScreenRecordingPermissionsForAppSnapIn"],
    target: null,
  },
  {
    id: "computer:status",
    section: "computer",
    title: "settings:computerStatus",
    keywords: ["settings:whetherAgentsCanSeeAndControlThisComputerS"],
    target: null,
  },
  {
    target: "setting-computer-control",
    id: "computer:how-agents-use-the-desktop",
    section: "computer",
    title: "settings:computerControl",
    keywords: ["settings:letTheAgentUseTheDesktopInAnyChat2"],
  },
  {
    id: "computer:always-allowed",
    section: "computer",
    title: "settings:alwaysAllowed",
    keywords: ["settings:durablePerAppAlwaysAllowGrantsFromComputerApprovals"],
    target: null,
  },
  {
    id: "storage:disk-space",
    section: "storage",
    title: "settings:storage_diskSpace",
    keywords: ["settings:storage_diskSpaceKeywords"],
    target: null,
  },
  {
    id: "storage:managed-worktrees",
    section: "storage",
    title: "onboarding:managedWorktrees",
    keywords: ["settings:reviewAndCleanUpTheWorktreesCreatedBySynara"],
    target: null,
  },
  {
    id: "archived:archived-threads",
    section: "archived",
    title: "settings:archivedThreads",
    keywords: ["settings:viewAndRestoreArchivedThreadsUnarchiveHistory"],
    target: null,
  },
  {
    id: "skills:skills",
    section: "skills",
    title: "common:plugin_skillsSection",
    keywords: ["settings:everySkillFoundAcrossProvidersWithTogglesToControl"],
    target: null,
  },
  {
    target: SETTINGS_TARGETS.matesRecap,
    id: "mates:recap",
    section: "mates",
    title: "matesEditor:recap",
    keywords: ["matesEditor:recapKeywords"],
    applies: () => isSettingsSectionAvailable("mates"),
  },
  {
    target: SETTINGS_TARGETS.matesControlChats,
    id: "mates:control-chats",
    section: "mates",
    title: "matesEditor:controlChats",
    keywords: ["matesEditor:controlChatsKeywords"],
    applies: () => isSettingsSectionAvailable("mates"),
  },
  {
    target: SETTINGS_TARGETS.matesMergeProof,
    id: "mates:merge-proof",
    section: "mates",
    title: "matesEditor:mergeProof",
    keywords: ["matesEditor:mergeProofKeywords"],
    applies: () => isSettingsSectionAvailable("mates"),
  },
  {
    target: SETTINGS_TARGETS.matesParallelTasks,
    id: "mates:parallel-tasks",
    section: "mates",
    title: "matesEditor:parallelTasks",
    keywords: ["matesEditor:parallelTasksKeywords"],
    applies: () => isSettingsSectionAvailable("mates"),
  },

  {
    id: "usage:usage",
    section: "usage",
    title: "settings:usageAndBilling",
    keywords: ["settings:remainingQuotaAndCreditsForEachSignedInProvider"],
    target: null,
  },
  {
    id: "usage:sidebar-rings",
    section: "usage",
    title: "settings:sidebarUsageRings",
    keywords: ["settings:chooseUpToFourProviderAccountsForUsageRings"],
    target: null,
  },
  {
    id: "connectors:catalog",
    section: "connectors",
    title: "settings:connectors",
    keywords: ["settings:connectorsSearch"],
    target: null,
    applies: () => isSettingsSectionAvailable("connectors"),
  },
  {
    target: "setting-external-mcp-integrations",
    id: "integrations:external-mcp",
    section: "integrations",
    title: "settings:externalMCPIntegrations",
    keywords: ["settings:pairCodexClaudeAndOtherLocalMCPClientsWith"],
  },
  {
    id: "connections:this-computer",
    section: "connections",
    title: "settings:controlThisComputer",
    keywords: [
      "Devices that can control this Mac or computer. allow connections add iphone ipad qr code pairing approve revoke access trusted devices",
    ],
    target: null,
  },
  {
    id: "connections:other-computers",
    section: "connections",
    title: "settings:controlOtherDevices",
    keywords: [
      "Computers you can control from this one. host server laptop connect open remote relay back to this computer disconnect forget pairing code share workspace discoverable",
    ],
    target: null,
  },
  {
    id: "connections:ssh",
    section: "connections",
    title: "SSH",
    keywords: [
      "Link a headless machine with a short code, or forward the SSH port. device code link approve vps cli browserless",
    ],
    target: null,
  },
  {
    id: "connections:advanced",
    section: "connections",
    title: "settings:accountDevicesAndSessions",
    keywords: [
      "Advanced: devices signed in to your account, active sessions, and unlinking this machine. revoke sign out lost stolen last used end session unlink",
    ],
    target: null,
  },
];

const SETTINGS_SECTION_LABEL_BY_ID = new Map<SettingsSectionId, string>(
  SETTINGS_NAV_ITEMS.map((item) => [item.id, item.label]),
);

export function settingsSectionLabel(section: SettingsSectionId): string {
  const label = SETTINGS_SECTION_LABEL_BY_ID.get(section);
  return label === undefined ? section : t(label);
}

export function rankSettingsSearchEntries(
  query: string,
  limit: number,
  context: SettingsSearchContext | undefined = DEFAULT_SETTINGS_SEARCH_CONTEXT,
): readonly SettingsSearchEntry[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const resolvedContext = context ?? DEFAULT_SETTINGS_SEARCH_CONTEXT;
  const available = [
    ...SETTINGS_SEARCH_ENTRIES.filter((entry) => entry.applies?.(resolvedContext) ?? true),
    ...(isSettingsSectionAvailable("accounts")
      ? accountSearchEntries(resolvedContext.accounts ?? [])
      : []),
  ];
  const ranked = rankProviderDiscoveryItems(available, trimmed, searchHaystack);
  return ranked.slice(0, limit);
}

type SearchHaystack = ReadonlyArray<{ readonly value: string; readonly weight?: number }>;

const HAYSTACK_BY_ENTRY = new WeakMap<SettingsSearchEntry, SearchHaystack>();

function searchHaystack(entry: SettingsSearchEntry): SearchHaystack {
  const cached = HAYSTACK_BY_ENTRY.get(entry);
  if (cached) return cached;
  const haystack: SearchHaystack = [
    { value: entryText(entry, entry.title, "en") },
    {
      value: entry.keywords.map((keyword) => entryText(entry, keyword, "en")).join(" "),
      weight: 200,
    },
    {
      value: i18n.t(SETTINGS_SECTION_LABEL_BY_ID.get(entry.section) ?? entry.section, {
        lng: "en",
      }),
      weight: 400,
    },
  ];
  HAYSTACK_BY_ENTRY.set(entry, haystack);
  return haystack;
}
