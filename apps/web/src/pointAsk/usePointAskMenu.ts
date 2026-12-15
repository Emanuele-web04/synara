// The selected mate supplies the same discovery scope, provider and account as chat.
import type { Mate } from "@synara/contracts";
import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import type { ComposerTrigger } from "~/composer-logic";
import { useMemo } from "react";
import { resolveModelSelectionInstanceId } from "@synara/shared/providerInstances";
import { useQuery } from "@tanstack/react-query";
import { getProviderStartOptions, useAppSettings } from "~/appSettings";
import { useComposerDiscovery } from "~/components/chat/useComposerDiscovery";
import { useComposerCommandMenuItems } from "~/hooks/useComposerCommandMenuItems";
import { useTranslation } from "~/i18n";
import { useMentionableConnectors } from "~/lib/mcpConnectorsReactQuery";
import { rankProviderDiscoveryItems } from "~/lib/providerDiscovery";
import { providerAgentsQueryOptions } from "~/lib/providerDiscoveryReactQuery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useMatesStore } from "~/mates/matesStore";
import { useStore } from "~/store";
import { createComposerThreadMentionSourcesSelector } from "~/storeSelectors";

const NO_APP_COMMANDS = new Set<string>();

export function usePointAskMenu(mate: Mate, trigger: ComposerTrigger | null) {
  const { t } = useTranslation();
  const { settings } = useAppSettings();
  const { provider } = mate.modelSelection;
  const instanceId = resolveModelSelectionInstanceId(mate.modelSelection);
  const projects = useStore((state) => state.projects);
  const threads = useStore(useMemo(() => createComposerThreadMentionSourcesSelector(), []));
  const mates = useMatesStore((store) => store.data.mates);
  const homeDir = useQuery(serverConfigQueryOptions()).data?.homeDir ?? null;
  const cwd = projects.find((project) => project.id === mate.id)?.cwd ?? null;
  const options = getProviderStartOptions(settings, instanceId);
  const discovery = useComposerDiscovery({
    threadId: mate.threadId,
    selectedProvider: provider,
    selectedProviderInstanceId: instanceId,
    composerTrigger: trigger,
    composerCommandPicker: null,
    providerModelDiscoveryCwd: cwd,
    providerOptionsForDispatch: options,
    gitCwd: cwd,
    piAgentDir: settings.piAgentDir,
    ompAgentDir: settings.ompAgentDir,
  });
  const agents = useQuery(
    providerAgentsQueryOptions({
      provider,
      instanceId,
      ...(provider === "opencode"
        ? { cwd, binaryPath: options?.opencode?.binaryPath ?? null }
        : {}),
      enabled:
        trigger?.kind === "mention" && ["codex", "claudeAgent", "opencode"].includes(provider),
    }),
  );
  const connectors = useMentionableConnectors(provider);
  const items = useComposerCommandMenuItems({
    composerTrigger: discovery.effectiveComposerTrigger,
    provider,
    providerPlugins: discovery.providerPlugins,
    providerSkills: discovery.providerSkills,
    providerNativeCommands: discovery.providerNativeCommands,
    providerArtifacts: discovery.providerArtifacts,
    workspaceEntries: discovery.workspaceEntries,
    searchableModelOptions: [],
    supportsFastSlashCommand: false,
    canOfferCompactCommand: false,
    canOfferReviewCommand: false,
    canOfferForkCommand: false,
    canOfferSideCommand: false,
    canOfferExportCommand: false,
    canOfferDesignCommand: false,
    surfaceAppSlashCommands: NO_APP_COMMANDS,
    dynamicAgents: agents.data?.agents ?? [],
    threadMentionSources: { threads, projects, currentThreadId: mate.threadId },
    connectors,
  });
  const menu: ComposerCommandItem[] =
    trigger?.kind === "mention" && !discovery.isLocalFolderBrowserOpen
      ? rankProviderDiscoveryItems(mates, trigger.query, (m) => [{ value: m.name }]).map((m) => ({
          type: "recipient",
          id: "recipient:" + m.id,
          mate: m,
          label: m.name,
          description: m.role,
        }))
      : [];
  for (const item of items) {
    menu.push(
      item.type === "thread" && item.label === item.description
        ? { ...item, description: t("mates:pointAsk_chatContext") }
        : item,
    );
  }
  return { items: menu, discovery, homeDir };
}
