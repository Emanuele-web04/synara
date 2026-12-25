import type { Mate, MateStatus, ProjectId, ProviderKind, ThreadId } from "@synara/contracts";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  EditorActionList,
  type EditorActionRow,
} from "../components/codeEditor/EditorActionPicker";
import { MateFace, mateMood } from "../components/mates/MateFace";
import { resolveCoordinatorAppearance } from "../components/chat/group/coordinatorAppearance";
import { useProjectAgentSummaries } from "../components/chat/project/useProjectAgentSummaries";
import { ProjectSidebarIcon } from "../components/ProjectSidebarIcon";
import { ProviderIcon } from "../components/ProviderIcon";
import {
  resolveSidebarProjectRowLabel,
  resolveThreadStatusTrailingIndicator,
} from "../components/Sidebar.logic";
import { SidebarGlyph } from "../components/sidebarGlyphs";
import { SidebarLeadingIcon } from "../components/SidebarLeadingIcon";
import { SidebarMetaChipStack } from "../components/SidebarMetaChip";
import { SidebarProjectRowContent } from "../components/SidebarProjectRowContent";
import { PALETTE_ITEM_CLASS } from "../components/sidebarSearchPaletteStyles";
import { SidebarStatusTrailingGlyph } from "../components/SidebarStatusTrailingGlyph";
import { resolveThreadRowPrChip } from "../components/sidebarThreadMetaChips";
import { SidebarThreadRowContent } from "../components/SidebarThreadRowContent";
import { IconButton } from "../components/ui/icon-button";
import { usePortalWindow } from "../components/ui/portalContainer";
import { StatusDot } from "../components/ui/status-chip";
import { useDismissedThreadStatusKeys } from "../hooks/useDismissedThreadStatusKeys";
import { resolveThreadPullRequestFallback } from "../hooks/useThreadPullRequests";
import { useThreadMessageSearch } from "../hooks/useThreadMessageSearch";
import { useThreadStatusResolver } from "../hooks/useThreadStatusResolver";
import { useTranslation } from "../i18n";
import { isGroupContainerProject } from "../lib/groupProjects";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MessageCircleIcon,
  NewThreadIcon,
} from "../lib/icons";
import { spaceDisplayName } from "../lib/spaceGrouping";
import { isOrdinarySpaceProject } from "../lib/spaces";
import { cn } from "../lib/utils";
import { useMateProjectIds } from "../mates/mateHubs";
import { useMatesStore } from "../mates/matesStore";
import { usePinnedThreadsStore } from "../pinnedThreadsStore";
import {
  SIDEBAR_ROW_GAP_CLASS_NAME,
  SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME,
  SIDEBAR_SECTION_LABEL_CLASS_NAME,
} from "../sidebarRowStyles";
import { useStore } from "../store";
import { createSidebarDisplayThreadsSelector } from "../storeSelectors";
import { useWorkspacePathsStore } from "../workspacePathsStore";
import {
  groupQuickChatTargets,
  matesInOrder,
  quickChatNeedsYou,
  type QuickChatTarget,
  type QuickChatTargetGroup,
  type QuickChatThread,
} from "./quickChatTargets";

const WAITING_DOT = "bg-amber-500 dark:bg-amber-300/90";
const MATE_STATUS: Partial<Record<MateStatus, { labelKey: string; dot: string }>> = {
  waiting: { labelKey: "mates:status_waiting", dot: WAITING_DOT },
  working: { labelKey: "mates:status_working", dot: "bg-sky-500 dark:bg-sky-300/80" },
};

function useQuickChatThreads(): readonly QuickChatThread[] {
  const { t } = useTranslation();
  const selectThreads = useMemo(
    () => createSidebarDisplayThreadsSelector({ hideAutomationRunThreads: true }),
    [],
  );
  const threads = useStore(selectThreads);
  const pinnedThreadIds = usePinnedThreadsStore((store) => store.pinnedThreadIds);
  const projects = useStore((store) => store.projects);
  const spaces = useStore((store) => store.spaces);
  const mateProjectIds = useMateProjectIds();
  const resolveStatus = useThreadStatusResolver(useDismissedThreadStatusKeys());
  const homeDir = useWorkspacePathsStore((store) => store.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((store) => store.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((store) => store.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((store) => store.groupsWorkspaceRoot);
  return useMemo(() => {
    const paths = { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot };
    const places = new Map<
      ProjectId,
      Pick<QuickChatThread, "project" | "projectName" | "placeName">
    >(
      projects.map((project) => {
        const { id, name: projectName } = project;
        if (isOrdinarySpaceProject(project, paths)) {
          const placeName = project.spaceId
            ? spaceDisplayName(project.spaceId, spaces, undefined, t)
            : "";
          return [id, { project, projectName, placeName }];
        }
        return [
          id,
          isGroupContainerProject(project, paths)
            ? { project, projectName, placeName: t("workspace:hub") }
            : { project: null, projectName: t("workspace:general_chats"), placeName: "" },
        ];
      }),
    );
    return threads
      .filter((summary) => !mateProjectIds?.has(summary.projectId))
      .map((summary) => {
        const place = places.get(summary.projectId);
        return {
          summary,
          status: resolveStatus(summary),
          pinned: summary.isPinned === true || pinnedThreadIds.includes(summary.id),
          project: place?.project ?? null,
          projectName: place?.projectName ?? "",
          placeName: place?.placeName ?? "",
        };
      });
  }, [
    chatWorkspaceRoot,
    groupsWorkspaceRoot,
    homeDir,
    mateProjectIds,
    pinnedThreadIds,
    projects,
    resolveStatus,
    spaces,
    studioWorkspaceRoot,
    t,
    threads,
  ]);
}

/** Who a quick chat asks, as one small mark: a mate's face, a chat's provider, or a new chat. */
export function QuickChatMark({
  mate,
  provider,
  size,
}: {
  mate: Mate | null;
  /** Null for a new chat. */
  provider: ProviderKind | null;
  size: 18 | 24;
}) {
  if (mate) return <MateFace mate={mate} size={size} mood={mateMood(mate.status)} />;
  const glyphClass = size === 24 ? "size-[18px]" : "size-3.5";
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center text-foreground",
        size === 24 ? "size-6" : "size-[18px]",
      )}
    >
      {provider ? (
        <ProviderIcon provider={provider} className={glyphClass} />
      ) : (
        <NewThreadIcon className={glyphClass} />
      )}
    </span>
  );
}

function StatusMark({ label, dot }: { label: string; dot: string }) {
  return (
    <span className="flex shrink-0 items-center" title={label}>
      <StatusDot className={dot} aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

const ROW_META_CLASS =
  "max-w-[45%] shrink-0 truncate text-ui-meta text-[var(--color-text-foreground-tertiary)]";

/** The sidebar's spacing between what a row holds. */
function SidebarRow({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span className={cn("flex min-w-0 flex-1 items-center", SIDEBAR_ROW_GAP_CLASS_NAME, className)}>
      {children}
    </span>
  );
}

function HubIcon({ projectId }: { projectId: ProjectId }) {
  const { summariesByProjectId } = useProjectAgentSummaries();
  const { Icon, iconClassName } = resolveCoordinatorAppearance({
    ...summariesByProjectId.get(projectId),
  });
  return <Icon className={cn("size-4", iconClassName)} />;
}

/** A chat as the sidebar shows it: provider, title, draft, status and pull request. */
function ChatRow({
  thread: { summary, status },
  snippet,
  inProject,
  place,
}: {
  thread: QuickChatThread;
  snippet: string | undefined;
  /** Set in under its project's heading. */
  inProject: boolean;
  place: string | null;
}) {
  const trailingStatus = resolveThreadStatusTrailingIndicator({ status });
  const pr = summary.forkSourceThreadId
    ? null
    : resolveThreadPullRequestFallback({
        branch: summary.branch,
        hasDedicatedWorktree: summary.worktreePath !== null,
        lastKnownPr: summary.lastKnownPr,
        pullRequests: summary.pullRequests,
      });
  return (
    <span className={cn("min-w-0 flex-1", inProject && "ps-6", snippet && "py-1")}>
      <SidebarRow>
        <SidebarThreadRowContent
          thread={summary}
          terminalEntryPoint={false}
          terminalStatus={null}
          terminalCount={0}
          isActive={false}
          variant="standard"
          pendingStatusColorClass={status?.label === "Pending Approval" ? status.colorClass : null}
          suffix={place ? <span className={ROW_META_CLASS}>{place}</span> : undefined}
        />
        {trailingStatus ? <SidebarStatusTrailingGlyph status={trailingStatus} /> : null}
        {pr ? <SidebarMetaChipStack chips={[resolveThreadRowPrChip(pr)]} /> : null}
      </SidebarRow>
      {snippet ? (
        <span className="block truncate ps-5 text-ui-sm text-muted-foreground">{snippet}</span>
      ) : null}
    </span>
  );
}

const MATE_ROW_CLASS = cn(
  PALETTE_ITEM_CLASS,
  "flex w-full text-ui outline-none hover:bg-zinc-500/8 focus:bg-zinc-500/8 dark:hover:bg-zinc-400/10 dark:focus:bg-zinc-400/10",
);

function MatesPane({
  mates,
  threadId,
  chatsNeedYou,
  onChoose,
  onChats,
}: {
  mates: readonly Mate[];
  threadId: ThreadId;
  chatsNeedYou: boolean;
  onChoose: (target: QuickChatTarget) => void;
  /** Typing goes straight to finding a chat. */
  onChats: (query: string) => void;
}) {
  const { t } = useTranslation();
  const list = useRef<HTMLDivElement>(null);
  const rows = () => [...(list.current?.querySelectorAll("button") ?? [])];
  useEffect(() => {
    const element = list.current;
    const row =
      element?.querySelector<HTMLElement>('[aria-current="true"]') ??
      element?.querySelector<HTMLElement>("button");
    row?.focus();
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) {
      event.preventDefault();
      const all = rows();
      const active = list.current?.ownerDocument.activeElement;
      all.at((all.findIndex((row) => row === active) + step) % all.length)?.focus();
    } else if (event.key === "ArrowRight") {
      onChats("");
    } else if (/^\S$/u.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      onChats(event.key);
    }
  };
  return (
    <div ref={list} className="p-[5px]" onKeyDown={onKeyDown}>
      {mates.map((mate) => {
        const status = MATE_STATUS[mate.status];
        const current = mate.threadId === threadId;
        return (
          <button
            key={mate.id}
            type="button"
            className={MATE_ROW_CLASS}
            aria-current={current}
            onClick={() => onChoose({ kind: "mate", mate })}
          >
            <QuickChatMark mate={mate} provider={null} size={18} />
            <span className="min-w-0 flex-1 truncate text-start">{mate.name}</span>
            {status ? <StatusMark label={t(status.labelKey)} dot={status.dot} /> : null}
            {current ? <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" /> : null}
          </button>
        );
      })}
      <div className="mx-2.5 my-[5px] h-px bg-border" />
      <button type="button" className={MATE_ROW_CLASS} onClick={() => onChats("")}>
        <MessageCircleIcon className="mx-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-start">{t("chat:quickChatChats")}</span>
        {chatsNeedYou ? <StatusMark label={t("mates:needsYou")} dot={WAITING_DOT} /> : null}
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>
  );
}

function ChatsPane({
  threads,
  mates,
  threadId,
  initialQuery,
  onChoose,
  onBack,
}: {
  threads: readonly QuickChatThread[];
  mates: readonly Mate[];
  threadId: ThreadId;
  initialQuery: string;
  onChoose: (target: QuickChatTarget) => void;
  onBack: (() => void) | null;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(initialQuery);
  const search = query.trim();
  const messageMatches = useThreadMessageSearch(search, true);
  const newChatLabel = t("chat:sections_newThread");
  const groups = useMemo(
    () =>
      groupQuickChatTargets({
        threads,
        mates,
        currentThreadId: threadId,
        query: search,
        newChatLabel,
        messageMatches,
      }),
    [mates, messageMatches, newChatLabel, search, threadId, threads],
  );

  const toRow = (target: QuickChatTarget, group: QuickChatTargetGroup): EditorActionRow => {
    const run = () => onChoose(target);
    if (target.kind === "new") {
      return {
        id: "new",
        label: newChatLabel,
        content: (
          <SidebarRow>
            <SidebarLeadingIcon size="sm" tone={SIDEBAR_ROW_LABEL_TEXT_CLASS_NAME}>
              <SidebarGlyph icon={NewThreadIcon} variant="leading" />
            </SidebarLeadingIcon>
            <span className="truncate text-ui">{newChatLabel}</span>
          </SidebarRow>
        ),
        run,
      };
    }
    if (target.kind === "mate") {
      const { mate } = target;
      return {
        id: `mate:${mate.id}`,
        label: mate.name,
        content: (
          <SidebarRow>
            <QuickChatMark mate={mate} provider={null} size={18} />
            <span className="truncate text-ui">{mate.name}</span>
          </SidebarRow>
        ),
        run,
      };
    }
    const { summary, projectName, placeName } = target.thread;
    return {
      id: `thread:${summary.id}`,
      label: summary.title,
      content: (
        <ChatRow
          thread={target.thread}
          snippet={target.snippet}
          inProject={group.kind === "project"}
          place={
            search
              ? [projectName, placeName].filter(Boolean).join(" · ")
              : group.kind === "pinned"
                ? projectName
                : null
          }
        />
      ),
      run,
    };
  };
  const toGroup = (group: QuickChatTargetGroup): NonNullable<EditorActionRow["group"]> => {
    const section = (id: string, label: string) => ({
      id,
      heading: <span className={SIDEBAR_SECTION_LABEL_CLASS_NAME}>{label}</span>,
    });
    switch (group.kind) {
      case "new":
        return { id: "new" };
      case "mates":
        return section("mates", t("mates:railLabel"));
      case "pinned":
        return section("pinned", t("common:app_pinned"));
      case "chats":
        return section("chats", t("chat:quickChatChats"));
      case "project":
        return {
          id: group.project.id,
          heading: (
            <SidebarRow>
              <SidebarProjectRowContent
                icon={
                  group.project.kind === "group" ? (
                    <HubIcon projectId={group.project.id} />
                  ) : (
                    <ProjectSidebarIcon
                      cwd={group.project.cwd}
                      expanded
                      appearance={group.project.appearance}
                    />
                  )
                }
                label={resolveSidebarProjectRowLabel(group.project)}
                trailing={<span className={ROW_META_CLASS}>{group.placeName}</span>}
              />
            </SidebarRow>
          ),
        };
    }
  };

  return (
    <EditorActionList
      title={t("chat:quickChatSearch")}
      query={query}
      rows={groups.flatMap((group) => {
        const placed = toGroup(group);
        return group.targets.map((target) => ({ ...toRow(target, group), group: placed }));
      })}
      busy={false}
      bare
      inputLeading={
        onBack ? (
          <IconButton
            size="icon-xs"
            variant="chrome"
            className="ms-2"
            label={t("common:app_back")}
            onClick={onBack}
          >
            <ChevronLeftIcon className="size-3.5" />
          </IconButton>
        ) : undefined
      }
      listClassName="max-h-[320px] not-empty:px-[5px] not-empty:pb-[5px]"
      onQueryChange={setQuery}
      onChoose={(row) => void row.run()}
      onInputKeyDown={(event) => {
        if (event.key !== "Backspace" || query || !onBack) return;
        event.preventDefault();
        onBack();
      }}
    />
  );
}

export type SwitcherPane = "mates" | "chats";

export default function MiniChatSwitcher({
  threadId,
  startOn,
  className,
  onChoose,
  onClose,
}: {
  threadId: ThreadId;
  startOn: SwitcherPane;
  className?: string;
  onChoose: (target: QuickChatTarget) => void;
  onClose: () => void;
}) {
  const threads = useQuickChatThreads();
  const allMates = useMatesStore((store) => store.data.mates);
  const mates = useMemo(() => matesInOrder(allMates), [allMates]);
  // What to look for among the chats; null while the mates show.
  const [chatsQuery, setChatsQuery] = useState<string | null>(startOn === "chats" ? "" : null);
  const showsChats = chatsQuery !== null || mates.length === 0;

  const root = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  const switcherWindow = usePortalWindow();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!root.current?.contains(target) && !target.closest("[data-quick-chat-switch]")) close();
    };
    switcherWindow.addEventListener("keydown", onKeyDown, true);
    switcherWindow.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      switcherWindow.removeEventListener("keydown", onKeyDown, true);
      switcherWindow.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [switcherWindow]);

  return (
    <div
      ref={root}
      data-mini-chat-switcher=""
      className={cn(
        "shrink-0 overflow-hidden rounded-[14px] border border-border bg-(--mini-chat-base) text-popover-foreground",
        showsChats ? "w-full" : "w-[212px]",
        className,
      )}
    >
      {showsChats ? (
        <ChatsPane
          threads={threads}
          mates={mates}
          threadId={threadId}
          initialQuery={chatsQuery ?? ""}
          onChoose={onChoose}
          onBack={mates.length > 0 ? () => setChatsQuery(null) : null}
        />
      ) : (
        <MatesPane
          mates={mates}
          threadId={threadId}
          chatsNeedYou={quickChatNeedsYou(threads)}
          onChoose={onChoose}
          onChats={setChatsQuery}
        />
      )}
    </div>
  );
}
