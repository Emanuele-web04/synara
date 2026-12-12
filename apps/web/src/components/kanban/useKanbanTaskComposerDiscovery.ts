// FILE: useKanbanTaskComposerDiscovery.ts
// Purpose: Builds kanban task composer autocomplete items from provider/workspace discovery.
// Layer: Kanban UI hook
// Exports: useKanbanTaskComposerDiscovery

import type {
  ProviderAgentDescriptor,
  ProviderInstanceId,
  ProviderKind,
  ProviderStartOptions,
  ThreadId,
} from "@synara/contracts";
import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import type { ComposerTrigger } from "~/composer-logic";
import {
  buildSearchableModelOptions,
  useComposerCommandMenuItems,
} from "~/hooks/useComposerCommandMenuItems";
import { getLocalFolderBrowseRootPath } from "~/lib/localFolderMentions";
import { resolveProviderDiscoveryCwd } from "~/lib/providerDiscovery";
import { isMacNavigatorPlatform } from "~/lib/utils";
import type {
  ProviderModelOptionsByProviderInstance,
  ProviderModelPickerInstance,
} from "../chat/ProviderModelPicker";
import { useComposerDiscovery } from "../chat/useComposerDiscovery";
import type { ProviderModelOption } from "../../providerModelOptions";

const KANBAN_SUPPORTED_APP_SLASH_COMMANDS = new Set(["clear", "default", "plan"]);

export interface UseKanbanTaskComposerDiscoveryInput {
  readonly composerTrigger: ComposerTrigger | null;
  readonly selectedProvider: ProviderKind;
  readonly selectedProviderInstanceId: ProviderInstanceId;
  readonly modelOptionsByProvider: Record<
    ProviderKind,
    ReadonlyArray<ProviderModelOption & { isCustom?: boolean }>
  >;
  readonly modelOptionsByProviderInstance: ProviderModelOptionsByProviderInstance;
  readonly providerInstances: ReadonlyArray<ProviderModelPickerInstance>;
  readonly selectedRuntimeAgents: readonly ProviderAgentDescriptor[];
  readonly selectedProjectCwd: string | null;
  readonly serverCwd: string | null;
  readonly serverHomeDir: string | null;
  readonly scratchThreadId: ThreadId;
  readonly providerOptionsForDispatch: ProviderStartOptions | undefined;
  readonly hiddenProviders: readonly ProviderKind[];
  readonly providerOrder: readonly ProviderKind[];
  readonly piAgentDir: string | null;
  readonly ompAgentDir: string | null;
}

export function useKanbanTaskComposerDiscovery(input: UseKanbanTaskComposerDiscoveryInput): {
  readonly mentionTriggerQuery: string;
  readonly isLocalFolderBrowserOpen: boolean;
  readonly localFolderBrowseRootPath: string | null;
  readonly composerMenuItems: ComposerCommandItem[];
  readonly isComposerMenuLoading: boolean;
} {
  const {
    composerTrigger,
    selectedProvider,
    selectedProviderInstanceId,
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    providerInstances,
    selectedRuntimeAgents,
    selectedProjectCwd,
    serverCwd,
    serverHomeDir,
    scratchThreadId,
    providerOptionsForDispatch,
    hiddenProviders,
    providerOrder,
    piAgentDir,
    ompAgentDir,
  } = input;

  const localFolderBrowseRootPath = getLocalFolderBrowseRootPath(
    serverHomeDir,
    isMacNavigatorPlatform(),
  );
  const {
    mentionTriggerQuery,
    isLocalFolderBrowserOpen,
    isComposerMenuLoading,
    providerPlugins,
    providerNativeCommands,
    providerSkills,
    providerArtifacts,
    workspaceEntries,
  } = useComposerDiscovery({
    threadId: scratchThreadId,
    selectedProvider,
    selectedProviderInstanceId,
    composerTrigger,
    composerCommandPicker: null,
    providerModelDiscoveryCwd: resolveProviderDiscoveryCwd({
      activeThreadWorktreePath: null,
      activeProjectCwd: selectedProjectCwd,
      serverCwd,
    }),
    // The scratch composer uses custom command discovery settings only for OpenCode.
    providerOptionsForDispatch:
      selectedProvider === "opencode" ? providerOptionsForDispatch : undefined,
    gitCwd: selectedProjectCwd,
    piAgentDir,
    ompAgentDir,
  });
  const searchableModelOptions = buildSearchableModelOptions({
    providerOptions: providerInstances
      .filter((instance) => instance.enabled)
      .map((instance) => ({
        value: instance.provider,
        label: instance.label,
        instanceId: instance.instanceId,
      })),
    modelOptionsByProvider,
    modelOptionsByProviderInstance,
    providerOrder,
    hiddenProviders,
    protectedProviders: [selectedProvider],
  });
  const dynamicAgents = selectedRuntimeAgents.map((agent) =>
    agent.description
      ? { name: agent.name, displayName: agent.displayName, description: agent.description }
      : { name: agent.name, displayName: agent.displayName },
  );
  const composerMenuItems = useComposerCommandMenuItems({
    composerTrigger,
    provider: selectedProvider,
    providerPlugins,
    providerNativeCommands,
    providerSkills,
    workspaceEntries,
    searchableModelOptions,
    supportsFastSlashCommand: false,
    canOfferCompactCommand: false,
    canOfferReviewCommand: false,
    canOfferForkCommand: false,
    canOfferSideCommand: false,
    canOfferExportCommand: false,
    canOfferDesignCommand: false,
    surfaceAppSlashCommands: KANBAN_SUPPORTED_APP_SLASH_COMMANDS,
    providerArtifacts,
    dynamicAgents,
  });
  return {
    mentionTriggerQuery,
    isLocalFolderBrowserOpen,
    localFolderBrowseRootPath,
    composerMenuItems,
    isComposerMenuLoading,
  };
}
