import { autoAnimate } from "@formkit/auto-animate";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ProjectId, ThreadId } from "@synara/contracts";
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { setsEqual, useStableValue } from "~/hooks/useStableValue";
import { useThreadPullRequests, type ThreadPullRequest } from "~/hooks/useThreadPullRequests";
import type { WorkspaceProjectEntry } from "~/lib/hosts/workspaceSidebar";
import { arraysShallowEqual } from "~/storeNormalization";
import type { Project } from "~/types";
import type { SidebarDerivedProjectData } from "./Sidebar.logic";
import { SidebarMenu, SidebarMenuItem } from "./ui/sidebar";

const WINDOW_THRESHOLD = 48;
const INITIAL_PROJECTS = 16;

export type SortableProjectHandleProps = Pick<
  ReturnType<typeof useSortable>,
  "attributes" | "listeners" | "setActivatorNodeRef"
>;

function SortableProjectItem({
  projectId,
  children,
}: {
  projectId: string;
  children: (handleProps: SortableProjectHandleProps) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: projectId });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`relative rounded-md ${isDragging ? "z-20 opacity-80" : ""} ${isOver && !isDragging ? "ring-1 ring-primary/40" : ""}`}
    >
      {children({ attributes, listeners, setActivatorNodeRef })}
    </div>
  );
}

// Match the header, disclosure padding, thread gaps and fixed-height paging controls without mounting their trees.
function projectPlaceholderHeight(expanded: boolean, data: SidebarDerivedProjectData | undefined) {
  const threads = expanded ? (data?.visibleEntries.length ?? 0) : 0;
  const pager = expanded && (data?.canShowLessThreads || data?.canShowMoreThreads);
  const gaps = Math.max(1, threads + Number(Boolean(pager)));
  return `calc(${threads + 1} * var(--app-density-row-height, 1.75rem) + ${gaps * 0.125 + (pager ? 1.75 : 0)}rem)`;
}

const ProjectSlot = memo(function ProjectSlot({
  projectKey,
  height,
  children,
}: {
  projectKey: string;
  height: string | undefined;
  children: ReactNode;
}) {
  return (
    <SidebarMenuItem
      data-project-key={projectKey}
      className="rounded-md"
      aria-hidden={height ? true : undefined}
      style={height ? { height } : undefined}
    >
      {children}
    </SidebarMenuItem>
  );
});

function projectKeyForTarget(target: EventTarget) {
  return target instanceof Element
    ? (target.closest<HTMLElement>("[data-project-key]")?.dataset.projectKey ?? null)
    : null;
}

export function SidebarProjectList({
  projects,
  projectById,
  projectData,
  projectCwdById,
  manual,
  draggingKey,
  renderProject,
}: {
  projects: readonly WorkspaceProjectEntry[];
  projectById: ReadonlyMap<ProjectId, Project>;
  projectData: ReadonlyMap<ProjectId, SidebarDerivedProjectData>;
  projectCwdById: ReadonlyMap<ProjectId, string>;
  manual: boolean;
  draggingKey: string | null;
  renderProject: (
    entry: WorkspaceProjectEntry,
    handle: SortableProjectHandleProps | null,
    pullRequests: ReadonlyMap<ThreadId, ThreadPullRequest>,
  ) => ReactNode;
}) {
  const menu = useRef<HTMLUListElement>(null);
  const keys = useStableValue(
    projects.map((entry) => entry.key),
    arraysShallowEqual,
  );
  const windowed =
    projects.length > WINDOW_THRESHOLD && typeof IntersectionObserver !== "undefined";
  const [nearby, setNearby] = useState<ReadonlySet<string> | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [nativeDragKey, setNativeDragKey] = useState<string | null>(null);

  useLayoutEffect(() => {
    const list = menu.current;
    if (!list || manual) return;
    const controller = autoAnimate(list, { duration: 180, easing: "ease-out" });
    return () => controller.destroy?.();
  }, [manual]);

  useLayoutEffect(() => {
    const list = menu.current;
    if (!list || !windowed) return;
    const root = list.closest('[data-slot="scroll-area-viewport"]');
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (changes) => {
        for (const change of changes) {
          const key = (change.target as HTMLElement).dataset.projectKey;
          if (!key) continue;
          if (change.isIntersecting) visible.add(key);
          else visible.delete(key);
        }
        const next = new Set(visible);
        setNearby((previous) => (previous && setsEqual(previous, next) ? previous : next));
      },
      { root, rootMargin: "400px 0px" },
    );
    for (const child of list.children) observer.observe(child);
    return () => observer.disconnect();
  }, [windowed, keys]);

  const mounted = projects.filter(
    (entry, index) =>
      !windowed ||
      entry.session ||
      (nearby?.has(entry.key) ?? index < INITIAL_PROJECTS) ||
      entry.key === draggingKey ||
      entry.key === focusedKey ||
      entry.key === nativeDragKey,
  );
  const sortableKeys = useStableValue(
    mounted.map((entry) => entry.key),
    arraysShallowEqual,
  );
  const mountedKeys = new Set(sortableKeys);
  const mountedThreads = useStableValue(
    mounted.flatMap((entry) =>
      entry.session
        ? []
        : (projectData.get(entry.project.id)?.visibleEntries.map((row) => row.thread) ?? []),
    ),
    arraysShallowEqual,
  );
  const pullRequests = useThreadPullRequests({ threads: mountedThreads, projectCwdById });
  const items = projects.map((entry) => {
    const { key, project } = entry;
    const show = mountedKeys.has(key);
    return (
      <ProjectSlot
        key={key}
        projectKey={key}
        height={
          show
            ? undefined
            : projectPlaceholderHeight(
                projectById.get(project.id)?.expanded ?? false,
                projectData.get(project.id),
              )
        }
      >
        {!show ? null : manual ? (
          <SortableProjectItem projectId={key}>
            {(handle) => renderProject(entry, handle, pullRequests)}
          </SortableProjectItem>
        ) : (
          renderProject(entry, null, pullRequests)
        )}
      </ProjectSlot>
    );
  });
  return (
    <SidebarMenu
      ref={menu}
      data-testid="workspace-project-list"
      className="gap-3"
      onFocusCapture={
        windowed ? (event) => setFocusedKey(projectKeyForTarget(event.target)) : undefined
      }
      onBlurCapture={windowed ? () => setFocusedKey(null) : undefined}
      onDragStartCapture={
        windowed ? (event) => setNativeDragKey(projectKeyForTarget(event.target)) : undefined
      }
      onDragEndCapture={windowed ? () => setNativeDragKey(null) : undefined}
    >
      {manual ? (
        <SortableContext items={sortableKeys} strategy={verticalListSortingStrategy}>
          {items}
        </SortableContext>
      ) : (
        items
      )}
    </SidebarMenu>
  );
}
