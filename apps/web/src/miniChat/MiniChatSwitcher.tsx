import type {
  Mate,
  MateStatus,
  ProjectId,
  ProviderKind,
  SpaceId,
  ThreadId,
} from "@synara/contracts";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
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
import { SpacePicker } from "../components/SpaceSwitcher";
import { IconButton } from "../components/ui/icon-button";
import { usePortalWindow } from "../components/ui/portalContainer";
import { StatusDot } from "../components/ui/status-chip";
import { useDismissedThreadStatusKeys } from "../hooks/useDismissedThreadStatusKeys";
import { resolveThreadPullRequestFallback } from "../hooks/useThreadPullRequests";
import { useDisclosurePresence } from "../hooks/useDisclosurePresence";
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
import { POPOVER_ENTER_MOTION_CLASS } from "../lib/disclosureMotion";
import { resolveSpaceActivity } from "../lib/spaceActivity";
import { resolveActiveSpaceId, spaceDisplayName, spaceKey } from "../lib/spaceGrouping";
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
import { useSpacesUiStore } from "../spacesUiStore";
import { useStore } from "../store";
import { createSidebarDisplayThreadsSelector } from "../storeSelectors";
import { useVoidSpaceStore } from "../voidSpaceStore";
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
  if (mate) {
    return (
      <span data-quick-chat-mark="" className="flex shrink-0">
        <MateFace mate={mate} size={size} mood={mateMood(mate.status)} />
      </span>
    );
  }
  const glyphClass = size === 24 ? "size-[18px]" : "size-3.5";
  return (
    <span
      data-quick-chat-mark=""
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
  onChats: (query: string, byKeyboard: boolean) => void;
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
      onChats("", true);
    } else if (/^\S$/u.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      onChats(event.key, true);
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
      <button
        type="button"
        className={MATE_ROW_CLASS}
        onClick={(event) => onChats("", event.detail === 0)}
      >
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
  onMoves,
}: {
  threads: readonly QuickChatThread[];
  mates: readonly Mate[];
  threadId: ThreadId;
  initialQuery: string;
  onChoose: (target: QuickChatTarget) => void;
  onBack: ((byKeyboard: boolean) => void) | null;
  /** Whether what changes next is seen to move. */
  onMoves: (moves: boolean) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState(initialQuery);
  const search = query.trim();
  const messageMatches = useThreadMessageSearch(search, true);
  const newChatLabel = t("chat:sections_newThread");

  const spaces = useStore((store) => store.spaces);
  const voidSpace = useVoidSpaceStore((store) => store.voidSpace);
  const sidebarSpaceId = useSpacesUiStore((store) => store.activeSpaceId);
  const [pickedSpace, setPickedSpace] = useState<{ id: SpaceId | null; seen: boolean } | null>(
    null,
  );
  const spaceId = resolveActiveSpaceId(pickedSpace ? pickedSpace.id : sidebarSpaceId, spaces);
  const activityBySpaceId = useMemo(
    () =>
      resolveSpaceActivity(
        threads.flatMap(({ project, status }) =>
          project && project.kind !== "group" ? [{ project, status }] : [],
        ),
      ),
    [threads],
  );
  const pickSpace = (id: SpaceId | null, byKeyboard: boolean) => {
    onMoves(!byKeyboard);
    setPickedSpace({ id, seen: !byKeyboard });
  };
  const groups = useMemo(
    () =>
      groupQuickChatTargets({
        threads,
        mates,
        currentThreadId: threadId,
        spaceId: spaces.length > 0 ? spaceId : undefined,
        query: search,
        newChatLabel,
        messageMatches,
      }),
    [mates, messageMatches, newChatLabel, search, spaceId, spaces.length, threadId, threads],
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
                trailing={
                  group.project.kind === "group" ? (
                    <span className={ROW_META_CLASS}>{t("workspace:hub")}</span>
                  ) : null
                }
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
            onClick={(event) => onBack(event.detail === 0)}
          >
            <ChevronLeftIcon className="size-3.5" />
          </IconButton>
        ) : undefined
      }
      aboveRows={
        search || spaces.length === 0 ? undefined : (
          <SpacePicker
            className="px-[9px] pb-1.5"
            spaces={spaces}
            activeSpaceId={spaceId}
            activityBySpaceId={activityBySpaceId}
            voidSpace={voidSpace}
            onSelect={(id) => pickSpace(id, false)}
          />
        )
      }
      listKey={search ? "search" : spaceKey(spaceId)}
      listClassName={cn(
        "max-h-[320px] not-empty:px-[5px] not-empty:pb-[5px]",
        !search && pickedSpace?.seen && "sidebar-surface-enter",
      )}
      onQueryChange={(next) => {
        onMoves(false);
        setQuery(next);
      }}
      onChoose={(row) => void row.run()}
      onInputKeyDown={(event) => {
        if (query) return;
        if (event.key === "Backspace" && onBack) {
          event.preventDefault();
          onBack(true);
          return;
        }
        const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (step === 0 || spaces.length === 0) return;
        event.preventDefault();
        const ids = [null, ...spaces.map(({ id }) => id)];
        pickSpace(ids[(ids.indexOf(spaceId) + step + ids.length) % ids.length] ?? null, true);
      }}
    />
  );
}

export type SwitcherPane = "mates" | "chats";

interface MiniChatSwitcherProps {
  threadId: ThreadId;
  /** Null when it is closed, or on its way out. */
  pane: SwitcherPane | null;
  /** The keyboard opened it: it is just there. */
  instant: boolean;
  /** Below the line, rather than over the open chat. */
  hangs: boolean;
  onChoose: (target: QuickChatTarget) => void;
  onClose: () => void;
}

export default function MiniChatSwitcher(props: MiniChatSwitcherProps) {
  const { pane, instant, threadId } = props;
  const present = useDisclosurePresence(pane !== null);
  const [last, setLast] = useState({ pane, openings: 0 });
  if (pane !== last.pane) {
    setLast({ pane, openings: last.openings + (pane === null ? 0 : 1) });
  }
  const [startOn, setStartOn] = useState<SwitcherPane>("mates");
  if (pane !== null && pane !== startOn) setStartOn(pane);
  // On its way out it still shows what it showed, not the list the chosen chat would see.
  const [shownFor, setShownFor] = useState(threadId);
  if (pane !== null && threadId !== shownFor) setShownFor(threadId);
  if (!present || (pane === null && instant)) return null;
  return (
    <Switcher
      key={last.openings}
      {...props}
      threadId={shownFor}
      startOn={startOn}
      isOpen={pane !== null}
    />
  );
}

function Switcher({
  threadId,
  startOn,
  isOpen,
  instant,
  hangs,
  onChoose,
  onClose,
}: Omit<MiniChatSwitcherProps, "pane"> & { startOn: SwitcherPane; isOpen: boolean }) {
  const threads = useQuickChatThreads();
  const allMates = useMatesStore((store) => store.data.mates);
  const mates = useMemo(() => matesInOrder(allMates), [allMates]);
  // What to look for among the chats; null while the mates show.
  const [chatsQuery, setChatsQuery] = useState<string | null>(startOn === "chats" ? "" : null);
  const showsChats = chatsQuery !== null || mates.length === 0;
  // A click that shows something else moves the outline there; typing never does.
  const [moves, setMoves] = useState(false);
  const goTo = (query: string | null, byKeyboard: boolean) => {
    setMoves(!byKeyboard);
    setChatsQuery(query);
  };

  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const measure = useCallback((content: HTMLDivElement | null) => {
    if (!content) return;
    const read = () => setSize({ width: content.offsetWidth, height: content.offsetHeight });
    read();
    const view = content.ownerDocument.defaultView as (Window & typeof globalThis) | null;
    const observer = new (view ?? window).ResizeObserver(read);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const root = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);
  const switcherWindow = usePortalWindow();
  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen, switcherWindow]);

  return (
    <div
      ref={root}
      data-mini-chat-switcher=""
      inert={!isOpen}
      className={cn(
        "overflow-clip rounded-[14px] bg-(--mini-chat-base) text-popover-foreground ring-1 ring-border ring-inset",
        hangs
          ? "relative z-10 mt-(--mini-chat-gap) shrink-0 origin-top-left"
          : "absolute inset-x-0 top-[46px] z-30 mx-auto origin-top",
        !instant && POPOVER_ENTER_MOTION_CLASS,
        !instant && "duration-180 ease-(--mini-chat-ease)",
        moves && "transition-[scale,opacity,width,height]",
        !isOpen && "scale-98 opacity-0 duration-120",
      )}
      style={size ?? undefined}
    >
      <div
        ref={measure}
        {...(isOpen ? { "data-mini-chat-switcher-size": "" } : {})}
        className={cn(
          "absolute top-0 left-0",
          !showsChats ? "w-[212px]" : hangs ? "w-screen" : "w-[min(100vw-20px,380px)]",
        )}
      >
        <div
          key={showsChats ? "chats" : "mates"}
          className={cn(
            moves &&
              "transition-[opacity,translate] duration-180 ease-(--mini-chat-ease) starting:opacity-0 motion-reduce:transition-none",
            moves && (showsChats ? "starting:translate-x-2" : "starting:-translate-x-2"),
          )}
        >
          {showsChats ? (
            <ChatsPane
              threads={threads}
              mates={mates}
              threadId={threadId}
              initialQuery={chatsQuery ?? ""}
              onChoose={onChoose}
              onBack={mates.length > 0 ? (byKeyboard) => goTo(null, byKeyboard) : null}
              onMoves={setMoves}
            />
          ) : (
            <MatesPane
              mates={mates}
              threadId={threadId}
              chatsNeedYou={quickChatNeedsYou(threads)}
              onChoose={onChoose}
              onChats={goTo}
            />
          )}
        </div>
      </div>
    </div>
  );
}
