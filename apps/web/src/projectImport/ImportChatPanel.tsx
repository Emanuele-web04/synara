// FILE: ImportChatPanel.tsx
// Purpose: "Import a chat" inside the command palette. One field takes a conversation
//          ID, `claude --resume <id>`, `codex resume <id>`, a transcript path or title
//          text; Synara finds the account, store and project folder by itself and shows
//          them before copying. Empty input lists recent conversations from other tools.
// Layer: Web UI (project import)

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import type {
  ProjectId,
  ProjectImportSessionHit,
  ProviderInstanceId,
  ThreadId,
} from "@synara/contracts";
import { isWorkspaceRootWithin } from "@synara/shared/threadWorkspace";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { LuArrowLeft } from "react-icons/lu";

import { ComposerPickerMenuPopup } from "~/components/chat/ComposerPickerMenuPopup";
import { ProviderIcon } from "~/components/ProviderIcon";
import {
  PALETTE_GROUP_LABEL_CLASS,
  PALETTE_ICON_CLASS,
  PALETTE_INPUT_CLASS,
  PALETTE_ITEM_CLASS,
  PALETTE_META_CLASS,
  PALETTE_STATUS_CLASS,
  PALETTE_TEXT_CLASS,
} from "~/components/sidebarSearchPaletteStyles";
import { Button } from "~/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "~/components/ui/command";
import { Input } from "~/components/ui/input";
import { Menu, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "~/components/ui/menu";
import { isElectron } from "~/env";
import { useTranslation } from "~/i18n";
import { ChevronRightIcon, LoaderCircleIcon } from "~/lib/icons";
import { formatRelativeTimeAgo } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { useEnableImportSync } from "./useProjectImportRun";
import { projectImportAccountName } from "./logic";
import { ProjectImportDestinationMenu } from "./ProjectImportDestinationMenu";

const FIND_DEBOUNCE_MS = 200;
const FIND_STALE_TIME_MS = 15_000;
const AUTO_DESTINATION = "auto";

function hitKey(hit: ProjectImportSessionHit): string {
  return `${hit.thread.providerInstanceId}\u0000${hit.thread.key}`;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function ImportChatPanel(props: {
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onImportProjects: () => void;
  /** Opens the account + ID form for agents other than Codex and Claude Code. */
  readonly otherAgents: { readonly names: string; readonly open: () => void } | null;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [debouncedQuery] = useDebouncedValue(query.trim(), { wait: FIND_DEBOUNCE_MS });
  // Choices are tied to the search and conversation they were made for, so a new
  // search derives straight back to the defaults without a clearing effect.
  const [selection, setSelection] = useState<{ query: string; key: string } | null>(null);
  const [choice, setChoice] = useState<{
    key: string;
    projectId: ProjectId | null;
    relinkedRoot: string | null;
    locating: boolean;
    /** The account the copy continues with; null for the account it was found in. */
    destination: ProviderInstanceId | null;
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<{ key: string; message: string } | null>(null);
  const storeProjects = useStore((store) => store.projects);
  const syncSnapshot = useStore((store) => store.syncServerShellSnapshot);

  const search = useQuery({
    queryKey: ["project-import-find", debouncedQuery],
    queryFn: () =>
      ensureNativeApi().orchestration.findProjectImportSessions({ query: debouncedQuery }),
    staleTime: FIND_STALE_TIME_MS,
    placeholderData: (previous) => previous,
  });
  const result = search.data;
  const hits = result?.hits ?? [];
  const settled = !search.isPlaceholderData && debouncedQuery === query.trim();
  // Only results for the current input can back a card: a stale selection must
  // not import the previous conversation while a new search is pending.
  const card =
    (settled && selection?.query === debouncedQuery
      ? hits.find((hit) => hitKey(hit) === selection.key)
      : undefined) ??
    (settled && hits.length === 1 && (result?.kind === "id" || result?.kind === "path")
      ? hits[0]
      : undefined);
  const cardKey = card ? hitKey(card) : null;
  const current = choice && choice.key === cardKey ? choice : null;
  const updateChoice = (patch: Partial<NonNullable<typeof choice>>) => {
    if (!cardKey) return;
    setChoice({
      key: cardKey,
      projectId: current?.projectId ?? null,
      relinkedRoot: current?.relinkedRoot ?? null,
      locating: current?.locating ?? false,
      destination: current?.destination ?? null,
      ...patch,
    });
  };

  const existingProjects = storeProjects.filter((project) => project.kind === "project");
  const nameOf = (projectId: string) =>
    existingProjects.find((project) => project.id === projectId)?.name ?? null;
  // Other projects whose folder already contains this conversation.
  const alternatives = card
    ? existingProjects.filter(
        (project) =>
          project.id !== card.project.existingProjectId &&
          (isWorkspaceRootWithin(card.thread.cwd, project.cwd) ||
            isWorkspaceRootWithin(card.project.workspaceRoot, project.cwd)),
      )
    : [];

  const enableSync = useEnableImportSync();
  const importCard = async (
    hit: ProjectImportSessionHit,
    options?: { historyOnly: boolean; sync?: boolean },
  ) => {
    const { thread } = hit;
    if (thread.alreadyImported && thread.importedThreadId) {
      props.onOpenThread(thread.importedThreadId);
      props.onClose();
      return;
    }
    if (importing) return;
    setImporting(true);
    setImportError(null);
    const relinkedRoot = options?.historyOnly ? null : current?.relinkedRoot?.trim();
    // A refreshed search can drop the chosen account; the menu then shows the
    // conversation's own account, so that is what is sent.
    const chosenDestination = current?.destination;
    const destination = hit.destinations.some(
      (entry) => entry.providerInstanceId === chosenDestination,
    )
      ? chosenDestination
      : null;
    try {
      const api = ensureNativeApi();
      if (options?.sync) await enableSync();
      const imported = await api.orchestration.importProject({
        ...(options?.sync ? { sync: true } : {}),
        projectKey: hit.project.key,
        threadKey: thread.key,
        session: {
          provider: thread.provider,
          providerInstanceId: thread.providerInstanceId,
          externalId: thread.externalId,
        },
        ...(current?.projectId ? { projectId: current.projectId } : {}),
        ...(relinkedRoot ? { workspaceRoot: relinkedRoot } : {}),
        ...(destination && destination !== thread.providerInstanceId
          ? { destinationProviderInstanceId: destination }
          : {}),
      });
      try {
        syncSnapshot(await api.orchestration.getShellSnapshot());
      } catch {
        // Import events also reach the store; a reconnect hydrates the rest.
      }
      if (imported.threadId) props.onOpenThread(imported.threadId);
      props.onClose();
    } catch (error) {
      setImportError({
        key: hitKey(hit),
        message: errorText(error, t("workspace:projectImport_importFailed")),
      });
    } finally {
      setImporting(false);
    }
  };

  const locateFolder = async () => {
    if (!isElectron) {
      updateChoice({ locating: true });
      return;
    }
    try {
      const path = await ensureNativeApi().dialogs.pickFolder();
      if (path) updateChoice({ relinkedRoot: path, locating: true });
    } catch (error) {
      if (cardKey)
        setImportError({
          key: cardKey,
          message: errorText(error, t("onboarding:couldNotOpenTheFolderPicker")),
        });
    }
  };

  // A moved folder imports only once relinked, or through "History only".
  const canImportCard =
    !!card &&
    (card.project.directoryExists ||
      card.project.emptyWorkspace ||
      card.thread.alreadyImported ||
      !!current?.relinkedRoot?.trim());

  const listLabel =
    result?.kind === "recent"
      ? t("workspace:projectImport_recentInOtherTools")
      : t("workspace:projectImport_matchingConversations");
  const failedSources = result?.failedSources ?? [];

  return (
    <Command autoHighlight="always" mode="none">
      <div className="flex shrink-0 items-center ps-2">
        <Button
          size="icon"
          variant="ghost"
          aria-label={t("workspace:backToCommands")}
          className="size-7 shrink-0"
          onClick={() => {
            if (card && hits.length > 1) setSelection(null);
            else props.onBack();
          }}
        >
          <LuArrowLeft className="size-3.5" />
        </Button>
        <AutocompletePrimitive.Input
          autoFocus
          aria-label={t("workspace:projectImport_chatSearchLabel")}
          className={cn(PALETTE_INPUT_CLASS, "ps-2")}
          placeholder={t("workspace:projectImport_chatSearchPlaceholder")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && card) {
              event.preventDefault();
              if (canImportCard) void importCard(card);
              return;
            }
            if (event.key === "Backspace" && query.length === 0) {
              event.preventDefault();
              props.onBack();
            }
          }}
        />
        {search.isFetching ? (
          <LoaderCircleIcon className="me-4 size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : null}
      </div>
      {card ? (
        <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-border">
          <ImportChatCard
            hit={card}
            foundIn={hits.filter((hit) => hit.thread.externalId === card.thread.externalId).length}
            projectName={
              current?.projectId
                ? (nameOf(current.projectId) ?? card.project.title)
                : card.project.existingProjectId
                  ? (nameOf(card.project.existingProjectId) ?? card.project.title)
                  : t("workspace:projectImport_newProjectNamed", { value0: card.project.title })
            }
            projectChange={
              alternatives.length > 0 ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <Button
                        variant="link"
                        size="xs"
                        className="h-auto px-0 text-ui-sm text-muted-foreground hover:text-foreground sm:h-auto sm:text-ui-sm"
                      />
                    }
                  >
                    {t("workspace:projectImport_change")}
                  </MenuTrigger>
                  <ComposerPickerMenuPopup align="end" className="min-w-56">
                    <MenuRadioGroup
                      value={current?.projectId ?? AUTO_DESTINATION}
                      onValueChange={(value) =>
                        updateChoice({
                          projectId: value === AUTO_DESTINATION ? null : (value as ProjectId),
                        })
                      }
                    >
                      <MenuRadioItem value={AUTO_DESTINATION}>
                        <span className="min-w-0 truncate">
                          {card.project.existingProjectId
                            ? (nameOf(card.project.existingProjectId) ?? card.project.title)
                            : t("workspace:projectImport_newProjectNamed", {
                                value0: card.project.title,
                              })}
                        </span>
                      </MenuRadioItem>
                      {alternatives.map((project) => (
                        <MenuRadioItem key={project.id} value={project.id}>
                          <span className="min-w-0 truncate">{project.name}</span>
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </ComposerPickerMenuPopup>
                </Menu>
              ) : null
            }
            destinationChange={
              !card.thread.alreadyImported && card.destinations.length > 1 ? (
                <ProjectImportDestinationMenu
                  provider={card.thread.provider}
                  destinations={card.destinations}
                  value={current?.destination ?? card.thread.providerInstanceId}
                  onValueChange={(destination) => updateChoice({ destination })}
                  disabled={importing}
                />
              ) : null
            }
            relinkedRoot={current?.relinkedRoot ?? null}
            locating={current?.locating ?? false}
            onRelinkedRootChange={(path) => updateChoice({ relinkedRoot: path })}
            onLocateFolder={() => void locateFolder()}
            importing={importing}
            canImport={canImportCard}
            error={importError?.key === cardKey ? importError.message : null}
            onImport={(historyOnly, sync = false) => void importCard(card, { historyOnly, sync })}
          />
        </div>
      ) : (
        <CommandList className="max-h-[min(30rem,60vh)] min-h-0 not-empty:px-1.5 not-empty:pt-0 not-empty:pb-2">
          {hits.length > 0 ? (
            <CommandGroup>
              <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                <span>{listLabel}</span>
              </CommandGroupLabel>
              {hits.map((hit) => (
                <CommandItem
                  key={hitKey(hit)}
                  value={`import-chat:${hitKey(hit)}`}
                  className={PALETTE_ITEM_CLASS}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setSelection({ query: debouncedQuery, key: hitKey(hit) })}
                >
                  <ProviderIcon provider={hit.thread.provider} className={PALETTE_ICON_CLASS} />
                  <span className={PALETTE_TEXT_CLASS}>
                    {hit.thread.title || t("workspace:untitledConversation")}
                  </span>
                  <span className={PALETTE_META_CLASS}>
                    {[projectImportAccountName(hit.thread), hit.project.title].join(" · ")}
                  </span>
                  <span className="w-16 shrink-0 truncate text-right text-ui-meta text-[var(--color-text-foreground-tertiary)]">
                    {hit.thread.alreadyImported
                      ? t("workspace:alreadyPresent")
                      : formatRelativeTimeAgo(hit.thread.updatedAt)}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {props.otherAgents ? (
            <CommandGroup>
              <CommandItem
                value="import-chat:other-agents"
                className={PALETTE_ITEM_CLASS}
                onMouseDown={(event) => event.preventDefault()}
                onClick={props.otherAgents.open}
              >
                <span className="size-3.5 shrink-0" aria-hidden />
                <span className={PALETTE_TEXT_CLASS}>
                  {t("workspace:projectImport_otherAgents", { value0: props.otherAgents.names })}
                </span>
                <ChevronRightIcon className={PALETTE_ICON_CLASS} />
              </CommandItem>
            </CommandGroup>
          ) : null}
        </CommandList>
      )}
      {!card && settled && hits.length === 0 ? (
        <div className={cn(PALETTE_STATUS_CLASS, "shrink-0")}>
          {search.isError
            ? errorText(search.error, t("workspace:couldNotFindLocalProjects"))
            : debouncedQuery
              ? t("workspace:noLocalConversationMatches", { value0: debouncedQuery })
              : t("workspace:projectImport_noRecentConversations")}
        </div>
      ) : null}
      {failedSources.length > 0 && !card ? (
        <p className="shrink-0 px-4 pb-2 text-ui-sm text-warning">
          {failedSources
            .map((failure) =>
              t("workspace:projectImport_sourceFailed", {
                value0: projectImportAccountName(failure),
                value1: failure.error,
              }),
            )
            .join(" ")}
        </p>
      ) : null}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-2.5 text-ui-sm text-muted-foreground">
        <span className="truncate">{t("workspace:projectImport_wholeProjectQuestion")}</span>
        <Button
          variant="link"
          size="xs"
          className="h-auto shrink-0 px-0 text-ui-sm text-foreground sm:h-auto sm:text-ui-sm"
          onClick={() => {
            props.onClose();
            props.onImportProjects();
          }}
        >
          {t("workspace:projectImport_importWholeProjects")}
        </Button>
      </div>
    </Command>
  );
}

function ImportChatCard(props: {
  readonly hit: ProjectImportSessionHit;
  readonly foundIn: number;
  readonly projectName: string;
  readonly projectChange: ReactNode;
  /** "Continues with <account>", when the copy may continue with another account. */
  readonly destinationChange: ReactNode;
  readonly relinkedRoot: string | null;
  readonly locating: boolean;
  readonly onRelinkedRootChange: (path: string) => void;
  readonly onLocateFolder: () => void;
  readonly importing: boolean;
  readonly canImport: boolean;
  readonly error: string | null;
  readonly onImport: (historyOnly: boolean, sync?: boolean) => void;
}) {
  const { t } = useTranslation();
  const { hit } = props;
  const { thread } = hit;
  const missingFolder = !hit.project.directoryExists && !hit.project.emptyWorkspace;
  const account = (
    <span className="flex max-w-full min-w-0 items-center gap-2">
      <ProviderIcon provider={thread.provider} className="size-3.5 shrink-0" />
      <span className="truncate">{projectImportAccountName(thread)}</span>
    </span>
  );
  const location =
    hit.location === "subfolder"
      ? t("workspace:projectImport_locationSubfolder")
      : hit.location === "worktree"
        ? t("workspace:projectImport_locationWorktree")
        : hit.location === "elsewhere"
          ? t("workspace:projectImport_locationElsewhere")
          : null;
  return (
    <div className="space-y-3 px-4 pt-3.5 pb-4">
      <div className="space-y-0.5">
        <p className="text-ui-sm text-success">
          {t("workspace:projectImport_foundInAccounts", { count: props.foundIn })}
        </p>
        <p className="truncate text-ui-lg font-medium text-foreground" title={thread.title}>
          {thread.title || t("workspace:untitledConversation")}
        </p>
        <p className="text-ui-sm text-muted-foreground">
          {t("workspace:projectImport_lastActive", {
            value0: formatRelativeTimeAgo(thread.updatedAt),
          })}
        </p>
      </div>
      <dl className="divide-y divide-foreground/6 rounded-xl bg-foreground/[0.035] text-ui">
        <CardRow
          label={t("workspace:projectImport_account")}
          value={
            props.destinationChange ? (
              <span className="flex min-w-0 flex-col items-start">
                {account}
                {props.destinationChange}
              </span>
            ) : (
              account
            )
          }
          aside={hit.sourceHome}
        />
        <CardRow
          label={t("workspace:projectImport_folder")}
          value={
            <span className="truncate" title={thread.cwd}>
              {props.relinkedRoot || thread.cwd}
            </span>
          }
          aside={missingFolder ? t("workspace:projectImport_folderMoved") : location}
          asideClassName={missingFolder ? "text-warning" : undefined}
        />
        <CardRow
          label={t("workspace:projectImport_project")}
          value={<span className="truncate">{props.projectName}</span>}
          aside={props.projectChange}
        />
      </dl>
      {missingFolder && !thread.alreadyImported ? (
        <div className="space-y-2">
          <p className="text-ui-sm text-muted-foreground">
            {t("workspace:projectImport_folderMissing")}
          </p>
          {props.locating && !isElectron ? (
            <Input
              aria-label={t("workspace:newFolderFor", { value0: hit.project.title })}
              placeholder={t("workspace:optionalExistingFolderPath")}
              value={props.relinkedRoot ?? ""}
              onChange={(event) => props.onRelinkedRootChange(event.target.value)}
              className="h-8 rounded-lg text-ui sm:text-ui"
            />
          ) : null}
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-lg px-3 font-normal"
              disabled={props.importing}
              onClick={props.onLocateFolder}
            >
              {t("workspace:projectImport_locateFolder")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-lg px-3 font-normal"
              disabled={props.importing}
              onClick={() => props.onImport(true)}
            >
              {t("workspace:projectImport_historyOnly")}
            </Button>
          </div>
        </div>
      ) : null}
      {props.error ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {props.error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="min-w-0 flex-1 basis-40 text-ui-sm text-muted-foreground">
          {thread.alreadyImported
            ? t("workspace:projectImport_alreadyInSynara")
            : hit.project.emptyWorkspace
              ? t("workspace:projectImport_emptyWorkspace")
              : t("workspace:projectImport_syncHint")}
        </p>
        <Button
          size="sm"
          className="h-8 shrink-0 gap-2 rounded-lg px-3"
          disabled={props.importing || !props.canImport}
          variant={thread.alreadyImported ? "default" : "outline"}
          onClick={() => props.onImport(false)}
        >
          {props.importing ? (
            <LoaderCircleIcon className="size-3.5 animate-spin" aria-hidden />
          ) : null}
          {thread.alreadyImported
            ? t("workspace:projectImport_openChat")
            : t("workspace:projectImport_importChat")}
          <span aria-hidden className="text-ui-sm opacity-50">
            ↵
          </span>
        </Button>
        {!thread.alreadyImported ? (
          <Button
            size="sm"
            className="h-8 shrink-0 rounded-lg px-3"
            disabled={props.importing || !props.canImport}
            onClick={() => props.onImport(false, true)}
          >
            {t("workspace:projectImport_sync")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function CardRow(props: {
  readonly label: string;
  readonly value: ReactNode;
  readonly aside: ReactNode;
  readonly asideClassName?: string | undefined;
}) {
  return (
    <div className="flex items-center gap-3 px-3.5 py-2.5">
      <dt className="w-20 shrink-0 truncate text-ui-sm text-muted-foreground">{props.label}</dt>
      <dd className="flex min-w-0 flex-1 items-center">{props.value}</dd>
      {props.aside ? (
        <dd
          className={cn(
            "max-w-[40%] shrink-0 truncate text-right text-ui-sm text-muted-foreground",
            props.asideClassName,
          )}
        >
          {props.aside}
        </dd>
      ) : null}
    </div>
  );
}
