import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { SPACE_NAME_MAX_LENGTH, type ProjectId, type SpaceId } from "@synara/contracts";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

import type { Space } from "~/types";
import { createClientPointMenuAnchor } from "~/lib/clientPointMenuAnchor";
import {
  DEFAULT_VOID_SPACE,
  resolveActiveSpaceId,
  spaceDisplayName,
  spaceKey,
  type VoidSpacePresentation,
} from "~/lib/spaceGrouping";
import type { SpaceActivityTone } from "~/lib/spaceActivity";
import { cn } from "~/lib/utils";
import { PencilIcon, PlusIcon, ResetIcon, Trash2 } from "~/lib/icons";
import { SIDEBAR_SECTION_LABEL_CLASS_NAME } from "~/sidebarRowStyles";
import { SpaceIcon, type SpaceIconValue } from "./SpaceIcon";
import { ComposerPickerMenuPopup } from "./chat/ComposerPickerMenuPopup";
import {
  SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME,
  SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME,
  SidebarContextMenuIcon,
} from "./sidebarContextMenuStyles";
import { Menu, MenuGroup, MenuItem } from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { useTranslation } from "~/i18n";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";

export const PROJECT_SPACE_DRAG_MIME = "application/x-synara-project";

function readDraggedProjectId(event: DragEvent): ProjectId | null {
  try {
    const payload = JSON.parse(event.dataTransfer.getData(PROJECT_SPACE_DRAG_MIME)) as {
      projectId?: string;
    } | null;
    return payload?.projectId ? (payload.projectId as ProjectId) : null;
  } catch {
    return null;
  }
}

function isProjectDrag(event: DragEvent): boolean {
  return event.dataTransfer.types.includes(PROJECT_SPACE_DRAG_MIME);
}

/** Tones are per-theme because a 400-weight dot dies on the light sidebar and glares on the dark one; colours mirror the thread status dots. */
const SPACE_ACTIVITY_DOT_CLASS_NAME: Record<SpaceActivityTone, string> = {
  attention: "bg-amber-500 dark:bg-amber-300/90",
  running: "bg-sky-500 dark:bg-sky-300/80",
  completed: "bg-emerald-500 dark:bg-emerald-300/90",
};

const SPACE_ACTIVITY_LABEL: Record<SpaceActivityTone, string> = {
  attention: "Needs attention",
  running: "Working",
  completed: "Done",
};

/** Overflow distances are seeded at 0 and written onto the node by useTabStripOverflow, keeping the mask valid on first paint. */
const TAB_STRIP_FADE_CLASS_NAME =
  "mask-l-from-[calc(100%-min(var(--fade-size),var(--space-overflow-start)))] mask-r-from-[calc(100%-min(var(--fade-size),var(--space-overflow-end)))] [--fade-size:1.25rem] [--space-overflow-end:0px] [--space-overflow-start:0px]";

const SPACE_TAB_CLASS_NAME =
  "relative flex size-6 shrink-0 cursor-pointer touch-none items-center justify-center rounded-md text-[var(--color-text-foreground-tertiary)] outline-hidden transition-colors hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-accent-foreground)] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

/** Hover and selection share one wash token, so selection rides the ring; it is inset so the active tab stays 24px wide. */
const SPACE_TAB_ACTIVE_CLASS_NAME =
  "bg-[var(--sidebar-accent-active)] text-[var(--sidebar-accent-foreground)] ring-1 ring-border/70 ring-inset";

function SpaceActivityDot({ tone }: { tone: SpaceActivityTone }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-0.5 right-0.5 size-1.5 rounded-full ring-2 ring-[var(--sidebar)]",
        SPACE_ACTIVITY_DOT_CLASS_NAME[tone],
      )}
    />
  );
}

type SortableState = ReturnType<typeof useSortable>;

interface SpaceTabSortable {
  setNodeRef: SortableState["setNodeRef"];
  style: CSSProperties;
  isDragging: boolean;
  /** Pointer activators only; dnd-kit attributes are deliberately not carried across, see SortableSpaceTab. */
  listeners: SortableState["listeners"];
}

function SpaceTab(props: {
  icon: SpaceIconValue;
  name: string;
  hint?: string;
  shortcutLabel?: string | null;
  active: boolean;
  activityTone: SpaceActivityTone | null;
  onSelect: () => void;
  onEdit?: () => void;
  gestureHint?: string;
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
  onProjectDrop?: (projectId: ProjectId) => void;
  sortable?: SpaceTabSortable;
}) {
  const toneLabel = props.activityTone ? SPACE_ACTIVITY_LABEL[props.activityTone] : null;
  const detail = toneLabel ?? props.hint ?? null;
  // Counter, not boolean: dragenter and dragleave also fire for the tab's child spans and a boolean would flicker off.
  const dragDepthRef = useRef(0);
  const [dropActive, setDropActive] = useState(false);
  const { onProjectDrop } = props;

  const dropHandlers = onProjectDrop
    ? {
        onDragOver: (event: DragEvent<HTMLButtonElement>) => {
          if (!isProjectDrag(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        },
        onDragEnter: (event: DragEvent<HTMLButtonElement>) => {
          if (!isProjectDrag(event)) return;
          dragDepthRef.current += 1;
          setDropActive(true);
        },
        onDragLeave: (event: DragEvent<HTMLButtonElement>) => {
          if (!isProjectDrag(event)) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDropActive(false);
        },
        onDrop: (event: DragEvent<HTMLButtonElement>) => {
          dragDepthRef.current = 0;
          setDropActive(false);
          const projectId = readDraggedProjectId(event);
          if (!projectId) return;
          event.preventDefault();
          onProjectDrop(projectId);
        },
      }
    : {};

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            {...props.sortable?.listeners}
            ref={props.sortable?.setNodeRef}
            type="button"
            role="tab"
            data-space-tab
            aria-selected={props.active}
            tabIndex={props.active ? 0 : -1}
            aria-label={[props.name, props.hint, toneLabel].filter(Boolean).join(", ")}
            onClick={props.onSelect}
            {...(props.onEdit ? { onDoubleClick: props.onEdit } : {})}
            {...(props.onContextMenu ? { onContextMenu: props.onContextMenu } : {})}
            {...dropHandlers}
            {...(props.sortable ? { style: props.sortable.style } : {})}
            className={cn(
              SPACE_TAB_CLASS_NAME,
              props.active && SPACE_TAB_ACTIVE_CLASS_NAME,
              props.sortable?.isDragging && "z-20 opacity-70",
              dropActive && "bg-[var(--sidebar-accent)] ring-1 ring-ring ring-inset",
            )}
          />
        }
      >
        <SpaceIcon icon={props.icon} className="size-3.5" />
        {props.activityTone ? <SpaceActivityDot tone={props.activityTone} /> : null}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {props.name}
        {detail ? (
          <span className="text-[var(--color-text-foreground-tertiary)]"> · {detail}</span>
        ) : null}
        {props.shortcutLabel ? (
          <span className="text-[var(--color-text-foreground-tertiary)]">
            {" "}
            · {props.shortcutLabel}
          </span>
        ) : null}
        {props.gestureHint ? (
          <span className="mt-0.5 block text-[0.9em] text-[var(--color-text-foreground-tertiary)]">
            {props.gestureHint}
          </span>
        ) : null}
      </TooltipPopup>
    </Tooltip>
  );
}

function SortableSpaceTab(props: {
  space: Space;
  shortcutLabel: string | null;
  active: boolean;
  activityTone: SpaceActivityTone | null;
  onSelect: () => void;
  onEdit: () => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>) => void;
  onProjectDrop: (projectId: ProjectId) => void;
}) {
  // sortable.attributes is dropped whole: role and tabIndex fight the tab role, and its keyboard-drag hints would switch Space.
  const sortable = useSortable({ id: props.space.id });

  return (
    <SpaceTab
      icon={props.space.icon}
      name={props.space.name}
      shortcutLabel={props.shortcutLabel}
      active={props.active}
      activityTone={props.activityTone}
      gestureHint="Double-click to edit · Drag to reorder"
      onSelect={props.onSelect}
      onEdit={props.onEdit}
      onContextMenu={props.onContextMenu}
      onProjectDrop={props.onProjectDrop}
      sortable={{
        setNodeRef: sortable.setNodeRef,
        style: {
          transform: CSS.Translate.toString(sortable.transform),
          transition: sortable.transition,
          ...(sortable.isDragging ? { cursor: "grabbing" } : {}),
        },
        isDragging: sortable.isDragging,
        listeners: sortable.listeners,
      }}
    />
  );
}

/** Written as custom properties, not state, to avoid re-rendering the strip every scroll frame; ScrollArea adds a tab stop. */
function useTabStripOverflow(dependencyKey: string) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;

    const update = () => {
      node.style.setProperty("--space-overflow-start", `${Math.round(node.scrollLeft)}px`);
      node.style.setProperty(
        "--space-overflow-end",
        `${Math.round(Math.max(0, node.scrollWidth - node.clientWidth - node.scrollLeft))}px`,
      );
    };

    update();
    node.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      node.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [dependencyKey]);

  return scrollerRef;
}

function SpaceNameLabel(props: {
  displayName: string;
  takenNames: ReadonlyArray<string>;
  onRename: (name: string) => void;
}) {
  const { t } = useTranslation();

  const [draft, setDraft] = useState<string | null>(null);

  if (draft === null) {
    return (
      <span
        className="cursor-text truncate"
        onDoubleClick={() => setDraft(props.displayName)}
        title={t("common:workspace_doubleClickToRename")}
      >
        {props.displayName}
      </span>
    );
  }

  const trimmed = draft.trim();
  const isValid =
    trimmed.length > 0 &&
    !props.takenNames.some((name) => name.trim().toLowerCase() === trimmed.toLowerCase());
  const commit = () => {
    if (isValid && trimmed !== props.displayName) props.onRename(trimmed);
    setDraft(null);
  };

  return (
    <input
      value={draft}
      autoFocus
      maxLength={SPACE_NAME_MAX_LENGTH}
      aria-label={t("common:spaceName")}
      aria-invalid={!isValid}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (isImeComposingKeyEvent(event.nativeEvent)) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          setDraft(null);
        }
      }}
      className={cn(
        "-mx-0.5 w-full min-w-0 rounded-sm bg-transparent px-0.5 outline-hidden ring-1",
        isValid ? "ring-ring/40" : "ring-destructive/60",
      )}
    />
  );
}

interface SpaceSwitcherProps {
  spaces: ReadonlyArray<Space>;
  activeSpaceId: SpaceId | null;
  activityBySpaceId: ReadonlyMap<SpaceId | null, SpaceActivityTone>;
  voidSpace: VoidSpacePresentation;
  onSelect: (spaceId: SpaceId | null) => void;
  onCreate: () => void;
  onEdit: (space: Space) => void;
  onDelete: (space: Space) => void;
  onReorder: (orderedSpaceIds: ReadonlyArray<SpaceId>, movedSpaceId: SpaceId) => void;
  onRenameSpace: (space: Space, name: string) => void;
  onEditVoid: () => void;
  onRenameVoid: (name: string) => void;
  onResetVoid: () => void;
  onDropProject: (projectId: ProjectId, spaceId: SpaceId | null) => void;
  jumpShortcutLabelForTab?: (tabIndex: number) => string | null;
}

/** Manual activation: selecting a Space is a route change that tears down a context, so sweeping would navigate per keypress. */
function moveSpaceTabFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-space-tab]"),
  );
  if (tabs.length === 0) return;
  const currentIndex = tabs.indexOf(
    event.currentTarget.ownerDocument.activeElement as HTMLButtonElement,
  );
  const nextIndex =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : event.key === "ArrowLeft"
          ? (Math.max(currentIndex, 0) - 1 + tabs.length) % tabs.length
          : (Math.max(currentIndex, -1) + 1) % tabs.length;
  event.preventDefault();
  tabs[nextIndex]?.focus();
}

/** The same strip for looking at a Space without going there or changing any. */
export function SpacePicker({
  spaces,
  activeSpaceId,
  activityBySpaceId,
  voidSpace,
  className,
  onSelect,
}: Pick<
  SpaceSwitcherProps,
  "spaces" | "activeSpaceId" | "activityBySpaceId" | "voidSpace" | "onSelect"
> & { className?: string }) {
  const { t } = useTranslation();
  const scrollerRef = useTabStripOverflow(spaces.map((space) => space.id).join());
  const tabs = [{ id: null, ...voidSpace }, ...spaces];
  return (
    <div className={className}>
      <div className={cn("flex h-7 items-center px-1.5", SIDEBAR_SECTION_LABEL_CLASS_NAME)}>
        <span className="truncate">{spaceDisplayName(activeSpaceId, spaces, voidSpace, t)}</span>
      </div>
      <div
        ref={scrollerRef}
        role="tablist"
        aria-label={t("common:spaces")}
        aria-orientation="horizontal"
        className={cn(
          "flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          TAB_STRIP_FADE_CLASS_NAME,
        )}
        onKeyDown={moveSpaceTabFocus}
      >
        {tabs.map(({ id, icon, name }) => (
          <SpaceTab
            key={spaceKey(id)}
            icon={icon}
            name={name}
            active={activeSpaceId === id}
            activityTone={activityBySpaceId.get(id) ?? null}
            onSelect={() => onSelect(id)}
          />
        ))}
      </div>
    </div>
  );
}

export function SpaceSwitcher(props: SpaceSwitcherProps) {
  if (props.spaces.length === 0) {
    return null;
  }
  return <SpaceSwitcherStrip {...props} />;
}

function SpaceSwitcherStrip(props: SpaceSwitcherProps) {
  const { t } = useTranslation();

  const { onSelect } = props;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [contextState, setContextState] = useState<{
    space: Space | null;
    position: { x: number; y: number };
  } | null>(null);
  /** A finished drag still ends in a click on the picked-up tab; the flag is armed on drag start and disarmed by the next press. */
  const dragEndedRef = useRef(false);
  const contextAnchor = useMemo(
    () => (contextState ? createClientPointMenuAnchor(contextState.position) : null),
    [contextState],
  );
  const spaceOrderKey = props.spaces.map((space) => space.id).join();
  const scrollerRef = useTabStripOverflow(spaceOrderKey);
  /** activeSpaceId can name a Space with no tab (restored before spaces load, or deleted elsewhere); resolve to unassigned. */
  const activeSpaceId = resolveActiveSpaceId(props.activeSpaceId, props.spaces);
  const activeSpace = activeSpaceId
    ? (props.spaces.find((space) => space.id === activeSpaceId) ?? null)
    : null;
  const activeSpaceName = spaceDisplayName(activeSpaceId, props.spaces, props.voidSpace, t);
  const takenNames = [
    ...props.spaces.filter((space) => space.id !== activeSpaceId).map((space) => space.name),
    ...(activeSpace ? [props.voidSpace.name] : []),
  ];
  const voidIsCustomized =
    props.voidSpace.name !== DEFAULT_VOID_SPACE.name ||
    props.voidSpace.icon !== DEFAULT_VOID_SPACE.icon;

  const selectFromClick = useCallback(
    (spaceId: SpaceId | null) => {
      if (dragEndedRef.current) {
        dragEndedRef.current = false;
        return;
      }
      onSelect(spaceId);
    },
    [onSelect],
  );

  useEffect(() => {
    if (activeSpaceId === null) return;
    scrollerRef.current
      ?.querySelector<HTMLButtonElement>('[data-space-tab][aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeSpaceId, scrollerRef, spaceOrderKey]);

  return (
    <div className="mb-2">
      <div
        className={cn(
          "flex h-7 min-w-0 items-center px-2 py-0.5",
          SIDEBAR_SECTION_LABEL_CLASS_NAME,
        )}
      >
        <SpaceNameLabel
          // Keyed by active space so switching mid-edit discards the draft instead of binding the input to another space's rename handler.
          key={spaceKey(activeSpaceId)}
          displayName={activeSpaceName}
          takenNames={takenNames}
          onRename={(name) => {
            if (activeSpace) props.onRenameSpace(activeSpace, name);
            else props.onRenameVoid(name);
          }}
        />
      </div>

      {/* px-1 centres a 24px tab's glyph on the same x as a project row's glyph; gap-1 because washed adjacent tabs blob together at 2px. */}
      <div className="flex items-center gap-1 px-1">
        <div
          role="tablist"
          aria-label={t("common:spaces")}
          aria-orientation="horizontal"
          className="flex min-w-0 flex-1 items-center gap-1"
          onKeyDown={moveSpaceTabFocus}
          // Every press starts a fresh interaction, clearing click suppression a cancelled drag armed but never spent.
          onPointerDownCapture={() => {
            dragEndedRef.current = false;
          }}
        >
          {/* Void keeps its place at the head even when renamed: it is not a stored row, so it has no sort order to move. */}
          <SpaceTab
            icon={props.voidSpace.icon}
            name={props.voidSpace.name}
            hint="Unassigned projects"
            gestureHint="Double-click to edit"
            shortcutLabel={props.jumpShortcutLabelForTab?.(0) ?? null}
            active={activeSpaceId === null}
            activityTone={props.activityBySpaceId.get(null) ?? null}
            onSelect={() => selectFromClick(null)}
            onEdit={props.onEditVoid}
            onContextMenu={(event) => {
              event.preventDefault();
              setContextState({ space: null, position: { x: event.clientX, y: event.clientY } });
            }}
            onProjectDrop={(projectId) => props.onDropProject(projectId, null)}
          />

          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToHorizontalAxis]}
            onDragStart={() => {
              dragEndedRef.current = true;
            }}
            onDragEnd={({ active, over }) => {
              if (!over || active.id === over.id) return;
              const previousIndex = props.spaces.findIndex((space) => space.id === active.id);
              const nextIndex = props.spaces.findIndex((space) => space.id === over.id);
              if (previousIndex < 0 || nextIndex < 0) return;
              const reordered = arrayMove([...props.spaces], previousIndex, nextIndex);
              props.onReorder(
                reordered.map((space) => space.id),
                active.id as SpaceId,
              );
            }}
          >
            <div
              ref={scrollerRef}
              className={cn(
                "flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
                TAB_STRIP_FADE_CLASS_NAME,
              )}
            >
              <SortableContext
                items={props.spaces.map((space) => space.id)}
                strategy={horizontalListSortingStrategy}
              >
                {props.spaces.map((space, index) => (
                  <SortableSpaceTab
                    key={space.id}
                    space={space}
                    shortcutLabel={props.jumpShortcutLabelForTab?.(index + 1) ?? null}
                    active={activeSpaceId === space.id}
                    activityTone={props.activityBySpaceId.get(space.id) ?? null}
                    onSelect={() => selectFromClick(space.id)}
                    onEdit={() => props.onEdit(space)}
                    onProjectDrop={(projectId) => props.onDropProject(projectId, space.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setContextState({
                        space,
                        position: { x: event.clientX, y: event.clientY },
                      });
                    }}
                  />
                ))}
              </SortableContext>
            </div>
          </DndContext>
        </div>

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("workspace:newSpace")}
                onClick={props.onCreate}
                className={cn(SPACE_TAB_CLASS_NAME, "text-[var(--color-text-foreground-tertiary)]")}
              />
            }
          >
            <PlusIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{t("workspace:newSpace")}</TooltipPopup>
        </Tooltip>
      </div>

      {contextState && contextAnchor ? (
        <Menu open onOpenChange={(open) => !open && setContextState(null)}>
          <ComposerPickerMenuPopup
            anchor={contextAnchor}
            align="start"
            side="bottom"
            sideOffset={0}
            className={SIDEBAR_CONTEXT_MENU_PANEL_CLASS_NAME}
          >
            <MenuGroup>
              <MenuItem
                className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                onClick={() => {
                  const target = contextState.space;
                  setContextState(null);
                  if (target) props.onEdit(target);
                  else props.onEditVoid();
                }}
              >
                <SidebarContextMenuIcon icon={PencilIcon} />
                <span>
                  {contextState.space ? t("common:editSpace2") : t("common:editNameAndIcon")}
                </span>
              </MenuItem>
              {contextState.space ? (
                // Neutral, not red: reddening this milder action would invert the hierarchy against the harder Delete project.
                <MenuItem
                  className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() => {
                    const target = contextState.space;
                    setContextState(null);
                    if (target) props.onDelete(target);
                  }}
                >
                  <SidebarContextMenuIcon icon={Trash2} />
                  <span>{t("common:deleteSpace")}</span>
                </MenuItem>
              ) : voidIsCustomized ? (
                <MenuItem
                  className={SIDEBAR_CONTEXT_MENU_ITEM_CLASS_NAME}
                  onClick={() => {
                    setContextState(null);
                    props.onResetVoid();
                  }}
                >
                  <SidebarContextMenuIcon icon={ResetIcon} />
                  <span>
                    {t("common:resetTo")} {DEFAULT_VOID_SPACE.name}
                  </span>
                </MenuItem>
              ) : null}
            </MenuGroup>
          </ComposerPickerMenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
