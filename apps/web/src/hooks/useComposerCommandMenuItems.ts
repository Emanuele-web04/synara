import type {
  Mate,
  McpConnector,
  ProjectEntry,
  ProviderAgentDescriptor,
  ProviderArtifactsState,
  ProviderInstanceId,
  ProviderNativeCommandDescriptor,
  ProviderKind,
  ProviderMentionReference,
  ProviderPluginDescriptor,
  ProviderSkillDescriptor,
} from "@synara/contracts";
import { getAgentMentionAutocompleteAliases } from "@synara/contracts";
import {
  buildCommandSearchFields,
  buildPluginSearchFields,
  buildSkillSearchFields,
  isInstalledProviderPlugin,
  normalizeProviderDiscoveryText,
  rankProviderDiscoveryItems,
} from "~/lib/providerDiscovery";
import {
  LOCAL_FOLDER_MENTION_NAME,
  matchesLocalFolderMentionShortcut,
} from "~/lib/localFolderMentions";
import { basenameOfPath } from "../file-icons";
import type { ComposerTrigger } from "../composer-logic";
import {
  filterComposerSlashCommands,
  getAvailableComposerSlashCommands,
  getProviderNativeSlashCommandSearchTerms,
  shouldHideProviderNativeCommandFromComposerMenu,
} from "../composerSlashCommands";
import { mcpConnectorMentionPath } from "@synara/shared/mcpConnectors";
import {
  mateMentionPathForMateId,
  threadMentionPathForThreadId,
} from "@synara/shared/threadMentions";
import { isGroupContainerKind } from "@synara/shared/projectContainers";

import type { ComposerCommandItem } from "../components/chat/ComposerCommandMenu";
import type { ProviderModelOption } from "../providerModelOptions";
import { getClaudeArtifactCommandNotice } from "../lib/claudeArtifactCommands";
import { compareProvidersByOrder } from "../providerOrdering";
import type { ComposerThreadMentionSource, Project } from "../types";
import { t, useTranslation } from "~/i18n";

type ComposerPluginSuggestion = {
  plugin: ProviderPluginDescriptor;
  mention: ProviderMentionReference;
};

export type SearchableModelOption = {
  provider: ProviderKind;
  instanceId: ProviderInstanceId;
  providerLabel: string;
  slug: string;
  name: string;
  searchSlug: string;
  searchName: string;
  searchProvider: string;
  searchUpstreamProvider: string;
};

const THREAD_MENTION_SUGGESTION_LIMIT = 20;

function threadSuggestionTitle(title: string): string {
  return title.trim() || "Untitled thread";
}

function threadSuggestionContainerName(
  project: Project | undefined,
  translate?: (message: string) => string,
): string {
  // Serialized mention names retain their original source names across language changes.
  // Only the suggestion description supplies a translator for localized display.
  if (!project) return translate?.("workspace:list_unknownProject") ?? "Unknown project";
  if (project.kind === "chat") return translate?.("workspace:general_chats") ?? "Chats";
  // Group containers (legacy "studio" included) use their own title in mentions.
  if (isGroupContainerKind(project.kind)) {
    return project.name.trim() || (translate?.("common:hubs") ?? "Hubs");
  }
  return (
    project.name.trim() ||
    project.folderName.trim() ||
    (translate?.("workspace:searchPalette_untitledProject") ?? "Untitled project")
  );
}

function threadSuggestionRecency(thread: ComposerThreadMentionSource): string {
  return thread.latestUserMessageAt ?? thread.lastVisitedAt ?? thread.createdAt;
}

interface ThreadMentionCandidate {
  readonly thread: ComposerThreadMentionSource;
  readonly title: string;
  readonly projectName: string;
  readonly mentionName: string;
}

function mentionNameKey(value: string): string {
  return value.trim().toLowerCase();
}

function makeUniqueMentionName(input: {
  readonly preferredName: string;
  readonly threadId: string;
  readonly reservedNames: ReadonlySet<string>;
  readonly usedNames: ReadonlySet<string>;
}): string {
  let attempt = 0;
  while (true) {
    const suffix =
      attempt === 0
        ? input.threadId.slice(-6) || input.threadId
        : attempt === 1
          ? input.threadId
          : `${input.threadId}:${attempt}`;
    const candidate = `${input.preferredName} (${suffix})`;
    const key = mentionNameKey(candidate);
    if (!input.reservedNames.has(key) && !input.usedNames.has(key)) {
      return candidate;
    }
    attempt += 1;
  }
}

// Mention tokens/chips resolve back to their reference by name, so two chats
// sharing a title would be indistinguishable once inserted (wrong provider
// icon, ambiguous context). Build friendly project-qualified names first, then
// guarantee uniqueness across the final serialized names with a stable id suffix.
function withDisambiguatedMentionNames(
  candidates: ReadonlyArray<Omit<ThreadMentionCandidate, "mentionName">>,
): ThreadMentionCandidate[] {
  const titleCounts = new Map<string, number>();
  const qualifiedCounts = new Map<string, number>();
  for (const candidate of candidates) {
    titleCounts.set(candidate.title, (titleCounts.get(candidate.title) ?? 0) + 1);
  }
  for (const candidate of candidates) {
    if ((titleCounts.get(candidate.title) ?? 0) > 1) {
      const qualified = `${candidate.title} (${candidate.projectName})`;
      qualifiedCounts.set(qualified, (qualifiedCounts.get(qualified) ?? 0) + 1);
    }
  }
  const preferredCandidates = candidates.map((candidate) => {
    const qualified = `${candidate.title} (${candidate.projectName})`;
    const preferredName =
      (titleCounts.get(candidate.title) ?? 0) <= 1
        ? candidate.title
        : (qualifiedCounts.get(qualified) ?? 0) > 1
          ? `${candidate.title} (${candidate.projectName}, ${candidate.thread.id.slice(-6)})`
          : qualified;
    return {
      thread: candidate.thread,
      title: candidate.title,
      projectName: candidate.projectName,
      preferredName,
    };
  });
  const preferredNameCounts = new Map<string, number>();
  for (const candidate of preferredCandidates) {
    const key = mentionNameKey(candidate.preferredName);
    preferredNameCounts.set(key, (preferredNameCounts.get(key) ?? 0) + 1);
  }
  const reservedNames = new Set(preferredNameCounts.keys());
  const usedNames = new Set<string>();

  return preferredCandidates.map((candidate) => {
    const preferredKey = mentionNameKey(candidate.preferredName);
    const mentionName =
      (preferredNameCounts.get(preferredKey) ?? 0) === 1 && !usedNames.has(preferredKey)
        ? candidate.preferredName
        : makeUniqueMentionName({
            preferredName: candidate.preferredName,
            threadId: candidate.thread.id,
            reservedNames,
            usedNames,
          });
    usedNames.add(mentionNameKey(mentionName));
    return {
      thread: candidate.thread,
      title: candidate.title,
      projectName: candidate.projectName,
      mentionName,
    };
  });
}

interface ThreadMentionSources {
  readonly threads: readonly ComposerThreadMentionSource[];
  readonly projects: readonly Project[];
  readonly currentThreadId: string | null;
}

function buildThreadMentionCandidates(input: ThreadMentionSources): ThreadMentionCandidate[] {
  const projectById = new Map(input.projects.map((project) => [project.id, project]));
  return withDisambiguatedMentionNames(
    input.threads
      .filter(
        (thread) => thread.id !== input.currentThreadId && (thread.archivedAt ?? null) === null,
      )
      .map((thread) => ({
        thread,
        title: threadSuggestionTitle(thread.title),
        projectName: threadSuggestionContainerName(projectById.get(thread.projectId)),
      })),
  );
}

// Resolves the mention a dropped chat row should insert: the exact name/path the
// `@` menu would produce, or null when that chat is not mentionable here.
export function resolveThreadMentionForThreadId(input: {
  readonly threads: readonly ComposerThreadMentionSource[];
  readonly projects: readonly Project[];
  readonly currentThreadId: string | null;
  readonly threadId: string;
}): { name: string; path: string } | null {
  const candidate = buildThreadMentionCandidates(input).find(
    ({ thread }) => thread.id === input.threadId,
  );
  if (!candidate) return null;
  return {
    name: candidate.mentionName,
    path: threadMentionPathForThreadId(candidate.thread.id),
  };
}

export function buildThreadMentionComposerItems(
  input: ThreadMentionSources & { readonly query: string },
  translate: typeof t = t,
): ComposerCommandItem[] {
  return rankThreadMentionCandidates(
    buildThreadMentionCandidates(input),
    input.projects,
    input.query,
    translate,
  );
}

function rankThreadMentionCandidates(
  candidates: readonly ThreadMentionCandidate[],
  projects: readonly Project[],
  search: string,
  translate: typeof t,
): ComposerCommandItem[] {
  const query = normalizeProviderDiscoveryText(search);
  const ranked = (
    query
      ? rankProviderDiscoveryItems(candidates, query, ({ title }) => [{ value: title }])
      : candidates.toSorted((left, right) =>
          threadSuggestionRecency(right.thread).localeCompare(threadSuggestionRecency(left.thread)),
        )
  ).slice(0, THREAD_MENTION_SUGGESTION_LIMIT);

  return ranked.map(({ thread, title, mentionName }) => ({
    id: `thread:${thread.id}`,
    type: "thread" as const,
    threadId: thread.id,
    provider: thread.provider,
    mention: { name: mentionName, path: threadMentionPathForThreadId(thread.id) },
    label: thread.title.trim() ? title : translate("workspace:searchPalette_untitledThread"),
    description: threadSuggestionContainerName(
      projects.find((project) => project.id === thread.projectId),
      translate,
    ),
  }));
}

export function buildSearchableModelOptions(input: {
  providerOptions: ReadonlyArray<{
    value: ProviderKind;
    label: string;
    instanceId?: ProviderInstanceId | undefined;
  }>;
  modelOptionsByProvider: Record<ProviderKind, ReadonlyArray<ProviderModelOption>>;
  modelOptionsByProviderInstance?:
    | Partial<Record<ProviderInstanceId, ReadonlyArray<ProviderModelOption>>>
    | undefined;
  providerOrder: readonly ProviderKind[];
  hiddenProviders: readonly ProviderKind[];
  protectedProviders: readonly ProviderKind[];
  lockedProvider?: ProviderKind | null;
}): SearchableModelOption[] {
  const hiddenProviderSet = new Set(input.hiddenProviders);
  const protectedProviderSet = new Set(input.protectedProviders);
  return input.providerOptions
    .toSorted((left, right) =>
      compareProvidersByOrder(input.providerOrder, left.value, right.value),
    )
    .filter((option) =>
      input.lockedProvider
        ? option.value === input.lockedProvider
        : protectedProviderSet.has(option.value) || !hiddenProviderSet.has(option.value),
    )
    .flatMap((option) => {
      const instanceId = option.instanceId ?? option.value;
      return (
        input.modelOptionsByProviderInstance?.[instanceId] ??
        input.modelOptionsByProvider[option.value]
      ).map(({ slug, name, upstreamProviderId, upstreamProviderName }) => ({
        provider: option.value,
        instanceId,
        providerLabel: option.label,
        slug,
        name,
        searchSlug: slug.toLowerCase(),
        searchName: name.toLowerCase(),
        searchProvider: option.label.toLowerCase(),
        searchUpstreamProvider: (upstreamProviderName ?? upstreamProviderId ?? "").toLowerCase(),
      }));
    });
}

type MateMentionSource = Pick<Mate, "id" | "name" | "role" | "threadId">;

export function buildMateMentionComposerItems(input: {
  mates: readonly MateMentionSource[];
  currentThreadId: string | null;
  query: string;
  otherMentionNames: ReadonlySet<string>;
}): ComposerCommandItem[] {
  const available = input.mates.filter((mate) => mate.threadId !== input.currentThreadId);
  const names = new Map<string, number>();
  for (const mate of available) {
    const key = mentionNameKey(mate.name);
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  const reservedNames = new Set([...names.keys(), ...input.otherMentionNames]);
  const usedNames = new Set<string>();
  return rankProviderDiscoveryItems(
    available,
    normalizeProviderDiscoveryText(input.query),
    ({ name, role }) => [{ value: name }, { value: role, weight: 150 }],
  )
    .slice(0, THREAD_MENTION_SUGGESTION_LIMIT)
    .map((mate) => {
      const key = mentionNameKey(mate.name);
      const name =
        names.get(key) === 1 && !input.otherMentionNames.has(key)
          ? mate.name
          : makeUniqueMentionName({
              preferredName: mate.name,
              threadId: mate.id,
              reservedNames,
              usedNames,
            });
      usedNames.add(mentionNameKey(name));
      return {
        id: `mate:${mate.id}`,
        type: "mate" as const,
        label: mate.name,
        description: mate.role,
        mention: { name, path: mateMentionPathForMateId(mate.id) },
      };
    });
}

export function buildConversationMentionItems(
  input: {
    readonly query: string;
    readonly threadSources: ThreadMentionSources | undefined;
    readonly mates: readonly MateMentionSource[] | null | undefined;
    readonly otherMentionNames: ReadonlySet<string>;
  },
  translate: typeof t = t,
): ComposerCommandItem[] {
  const { query, threadSources, mates } = input;
  const threads = threadSources ? buildThreadMentionCandidates(threadSources) : [];
  const mateThreadIds = mates?.length ? new Set(mates.map((mate) => mate.threadId)) : null;
  const chatItems = rankThreadMentionCandidates(
    mateThreadIds ? threads.filter(({ thread }) => !mateThreadIds.has(thread.id)) : threads,
    threadSources?.projects ?? [],
    query,
    translate,
  );
  if (!mates?.length) return chatItems;
  // A draft retains prior selections while the menu query changes. Reserve even
  // chats hidden by the query/limit or mentionable by dragging a sidebar row.
  const otherMentionNames = new Set(input.otherMentionNames);
  for (const candidate of threads) otherMentionNames.add(mentionNameKey(candidate.mentionName));
  return [
    ...chatItems,
    ...buildMateMentionComposerItems({
      mates,
      query,
      currentThreadId: threadSources?.currentThreadId ?? null,
      otherMentionNames,
    }),
  ];
}

export function useComposerCommandMenuItems(input: {
  composerTrigger: ComposerTrigger | null;
  provider: ProviderKind;
  providerPlugins: readonly ComposerPluginSuggestion[];
  providerNativeCommands: readonly ProviderNativeCommandDescriptor[];
  providerSkills: readonly ProviderSkillDescriptor[];
  workspaceEntries: readonly ProjectEntry[];
  searchableModelOptions: readonly SearchableModelOption[];
  supportsFastSlashCommand: boolean;
  canOfferCompactCommand: boolean;
  canOfferReviewCommand: boolean;
  canOfferForkCommand: boolean;
  canOfferSideCommand: boolean;
  canOfferExportCommand: boolean;
  canOfferDesignCommand: boolean;
  surfaceAppSlashCommands?: ReadonlySet<string>;
  /** Artifact publishing state reported by provider command discovery. */
  providerArtifacts?: ProviderArtifactsState | undefined;
  dynamicAgents: readonly ProviderAgentDescriptor[];
  threadMentionSources?: ThreadMentionSources;
  mates?: readonly MateMentionSource[] | null;
  /** Connected connectors this provider's sessions receive. */
  connectors?: readonly McpConnector[];
}): ComposerCommandItem[] {
  const { t } = useTranslation();

  const {
    composerTrigger,
    provider,
    providerPlugins,
    providerNativeCommands,
    providerSkills,
    workspaceEntries,
    searchableModelOptions,
    supportsFastSlashCommand,
    canOfferCompactCommand,
    canOfferReviewCommand,
    canOfferForkCommand,
    canOfferSideCommand,
    canOfferExportCommand,
    canOfferDesignCommand,
    surfaceAppSlashCommands,
    providerArtifacts,
    dynamicAgents,
    threadMentionSources,
    mates,
    connectors,
  } = input;

  if (!composerTrigger) return [];

  // Keep trigger-specific discovery outside ChatView so the view mostly orchestrates state.
  if (composerTrigger.kind === "mention") {
    const query = normalizeProviderDiscoveryText(composerTrigger.query);

    const agentItems: ComposerCommandItem[] = (() => {
      // Use dynamic agents when available, fallback to static
      if (dynamicAgents.length > 0) {
        return rankProviderDiscoveryItems(dynamicAgents, query, ({ name, displayName }) => [
          { value: name },
          { value: displayName },
        ]).map(({ name, displayName }) => ({
          id: `agent:${provider}:${name}`,
          type: "agent" as const,
          provider,
          alias: name,
          color: "violet" as const,
          label: `@${name}`,
          description: displayName,
        }));
      }
      // Static fallback
      return rankProviderDiscoveryItems(
        getAgentMentionAutocompleteAliases(provider),
        query,
        ({ alias, displayName }) => [{ value: alias }, { value: displayName }],
      ).map(({ alias, displayName, color }) => ({
        id: `agent:${provider}:${alias}`,
        type: "agent" as const,
        provider,
        alias,
        color,
        label: `@${alias}`,
        description: displayName,
      }));
    })();

    const connectorItems = rankProviderDiscoveryItems(connectors ?? [], query, (connector) => [
      { value: connector.name },
      { value: connector.presetId ?? "", weight: 200 },
    ]).map((connector) => ({
      id: `connector:${connector.connectorId}`,
      type: "connector" as const,
      connectorName: connector.name,
      mention: { name: connector.name, path: mcpConnectorMentionPath(connector.serverName) },
      label: connector.name,
      // Host only: some servers keep an API key in the URL path.
      description:
        connector.transport === "stdio" ? connector.command : new URL(connector.url).host,
    }));
    const installedPlugins = providerPlugins.filter(({ plugin }) =>
      isInstalledProviderPlugin(plugin),
    );
    const pluginItems = rankProviderDiscoveryItems(installedPlugins, query, ({ plugin }) =>
      buildPluginSearchFields(plugin),
    ).map(({ plugin, mention }) => ({
      id: `plugin:${plugin.id}`,
      type: "plugin" as const,
      plugin,
      mention,
      label: plugin.interface?.displayName ?? plugin.name,
      description: plugin.interface?.shortDescription ?? plugin.source.path,
    }));
    const localRootItems =
      matchesLocalFolderMentionShortcut(composerTrigger.query) && composerTrigger.query !== "/"
        ? [
            {
              id: "local-root",
              type: "local-root" as const,
              label: `@${LOCAL_FOLDER_MENTION_NAME}`,
              description: t("common:browseFoldersOnThisComputer"),
            },
          ]
        : [];
    const pathItems = workspaceEntries.map((entry) => ({
      id: `path:${entry.kind}:${entry.path}`,
      type: "path" as const,
      path: entry.path,
      pathKind: entry.kind,
      label: basenameOfPath(entry.path),
      description: entry.parentPath ?? "",
    }));
    const conversationItems = buildConversationMentionItems(
      {
        query: composerTrigger.query,
        threadSources: threadMentionSources,
        mates,
        otherMentionNames: new Set(
          mates?.length
            ? [
                ...installedPlugins.map(({ mention }) => mentionNameKey(mention.name)),
                ...(connectors ?? []).map(({ name }) => mentionNameKey(name)),
              ]
            : [],
        ),
      },
      t,
    );
    // Keep mention suggestions ordered by primary intent: connectors, plugins,
    // and chats first, then local context, then subagent delegation targets.
    return [
      ...connectorItems,
      ...pluginItems,
      ...conversationItems,
      ...localRootItems,
      ...pathItems,
      ...agentItems,
    ];
  }

  if (composerTrigger.kind === "slash-command" || composerTrigger.kind === "skill") {
    const query = normalizeProviderDiscoveryText(composerTrigger.query);
    // `/` is the universal picker surface; provider dispatch can adapt the
    // visible slash token to backend-specific skill syntax when needed.
    const skillItems: ComposerCommandItem[] = rankProviderDiscoveryItems(
      providerSkills,
      query,
      buildSkillSearchFields,
    ).map((skill) => ({
      id: `skill:${skill.path}`,
      type: "skill" as const,
      skill,
      label: skill.interface?.displayName ?? skill.name,
      description: skill.interface?.shortDescription ?? skill.description ?? skill.path,
    }));
    if (composerTrigger.kind === "skill") return skillItems;

    const availableCommands = getAvailableComposerSlashCommands({
      provider,
      supportsFastSlashCommand,
      canOfferCompactCommand,
      canOfferReviewCommand,
      canOfferForkCommand,
      canOfferSideCommand,
      canOfferExportCommand,
      canOfferDesignCommand,
      providerNativeCommandNames: providerNativeCommands.map((command) => command.name),
    });
    const visibleAppCommands = surfaceAppSlashCommands
      ? availableCommands.filter((command) => surfaceAppSlashCommands.has(command))
      : availableCommands;
    const visibleAppCommandSet = new Set(visibleAppCommands);
    const builtInItems = filterComposerSlashCommands(composerTrigger.query, visibleAppCommands).map(
      (definition) => ({
        id: `slash:${definition.command}`,
        type: "slash-command" as const,
        command: definition.command,
        label: definition.label,
        description: t(definition.description),
        source: definition.source,
      }),
    );
    const providerCommandItems = providerNativeCommands
      .filter(
        (command) =>
          !shouldHideProviderNativeCommandFromComposerMenu(provider, command.name, {
            availableAppCommands: visibleAppCommandSet,
          }),
      )
      .map((command) => ({
        command,
        aliasFields: getProviderNativeSlashCommandSearchTerms(provider, command.name).map(
          (term) => ({
            value: term,
          }),
        ),
      }));
    const rankedProviderCommandItems = rankProviderDiscoveryItems(
      providerCommandItems,
      query,
      ({ command, aliasFields }) => [...aliasFields, ...buildCommandSearchFields(command)],
    ).map(({ command }) => ({
      id: `provider-command:${provider}:${command.name}`,
      type: "provider-native-command" as const,
      provider,
      command: command.name,
      label: `/${command.name}`,
      description: command.description ?? t("common:runNativeCommand", { value0: provider }),
      notice: getClaudeArtifactCommandNotice(
        {
          provider,
          command: command.name,
          artifacts: providerArtifacts,
        },
        t,
      ),
    }));
    return [...builtInItems, ...rankedProviderCommandItems, ...skillItems];
  }

  return rankProviderDiscoveryItems(searchableModelOptions, composerTrigger.query, (option) => [
    { value: option.name },
    { value: option.slug },
    { value: option.searchName },
    { value: option.searchSlug },
    { value: option.providerLabel, weight: 200 },
    { value: option.searchProvider, weight: 200 },
    { value: option.searchUpstreamProvider, weight: 200 },
  ]).map(({ provider, instanceId, providerLabel, slug, name }) => ({
    id: `model:${instanceId}:${slug}`,
    type: "model" as const,
    provider,
    instanceId,
    model: slug,
    label: name,
    description: `${providerLabel} · ${slug}`,
  }));
}
