// FILE: SpaceSwitcher.tsx
// Purpose: Switch working context and move projects between Spaces.

import { useDroppable } from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import type { ProjectId, SpaceId } from "@synara/contracts";
import { useRef, useState, type DragEvent } from "react";

import { useTranslation } from "~/i18n";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  FoldersIcon,
  PencilIcon,
  PlusIcon,
  ResetIcon,
  SettingsIcon,
  Trash2,
} from "~/lib/icons";
import {
  DEFAULT_VOID_SPACE,
  resolveActiveSpaceId,
  spaceDisplayName,
  type SpaceGroup,
  spaceKey,
  type VoidSpacePresentation,
} from "~/lib/spaceGrouping";
import { cn } from "~/lib/utils";

import type { Space } from "~/types";
import { ComposerPickerMenuPopup } from "./chat/ComposerPickerMenuPopup";
import { SidebarIconButton } from "./SidebarIconButton";
import { DisclosureChevron } from "./ui/DisclosureChevron";
import { SpaceIcon } from "./SpaceIcon";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { IconButton } from "./ui/icon-button";
import {
  Menu,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "./ui/menu";

export type SpaceActivityTone = "attention" | "running" | "completed";

export const PROJECT_SPACE_DRAG_MIME = "application/x-synara-project";
export const REMOTE_PROJECT_SPACE_DRAG_MIME = "application/x-synara-remote-project";

function isProjectDrag(event: DragEvent): boolean {
  const types = event.dataTransfer.types;
  return types.includes(PROJECT_SPACE_DRAG_MIME) || types.includes(REMOTE_PROJECT_SPACE_DRAG_MIME);
}

function readDraggedProjectId(event: DragEvent): ProjectId | null {
  try {
    const payload = JSON.parse(event.dataTransfer.getData(PROJECT_SPACE_DRAG_MIME)) as {
      projectId?: unknown;
    } | null;
    return typeof payload?.projectId === "string" && payload.projectId
      ? (payload.projectId as ProjectId)
      : null;
  } catch {
    return null;
  }
}

const SPACE_ACTIVITY_DOT_CLASS_NAME: Record<SpaceActivityTone, string> = {
  attention: "bg-amber-500 dark:bg-amber-300/90",
  running: "bg-sky-500 dark:bg-sky-300/80",
  completed: "bg-emerald-500 dark:bg-emerald-300/90",
};

const SPACE_ACTIVITY_LABEL = {
  attention: "common:triageOutcome_needsAttention",
  running: "workspace:status_working",
  completed: "workspace:inboxChat_statusDone",
} as const;

interface SpaceSwitcherProps {
  spaces: ReadonlyArray<Space>;
  sectionHeader?: boolean;
  activeSpaceId: SpaceId | null;
  allProjects: boolean;
  activityBySpaceId: ReadonlyMap<SpaceId | null, SpaceActivityTone>;
  voidSpace: VoidSpacePresentation;
  onSelectAllProjects: () => void;
  onSelect: (spaceId: SpaceId | null) => void;
  onCreate: () => void;
  onEdit: (space: Space) => void;
  onDelete: (space: Space) => void;
  onReorder: (orderedSpaceIds: ReadonlyArray<SpaceId>, movedSpaceId: SpaceId) => void;
  onEditVoid: () => void;
  onResetVoid: () => void;
  jumpShortcutLabelForTab?: (tabIndex: number) => string | null;
}

export function SpaceProjectHeader(props: {
  group: SpaceGroup<unknown>;
  expanded: boolean;
  onToggle: () => void;
  onAddProject: () => void;
  onDropProject: (projectId: ProjectId, spaceId: SpaceId | null) => void;
  onDropRemoteProject: (key: string, spaceId: SpaceId | null) => void;
}) {
  const { t } = useTranslation();
  const { group, expanded } = props;
  const { setNodeRef, isOver } = useDroppable({
    id: "space:" + group.key,
    data: { spaceId: group.spaceId },
  });
  const [dragging, setDragging] = useState(false);
  const add = t("workspace:sections_addProject");
  const label = group.spaceId === null ? t("workspace:sections_projects") : group.name;
  return (
    <div
      ref={setNodeRef}
      className={cn(
        "flex min-w-0 items-center rounded-lg pe-1 hover:bg-sidebar-accent",
        group.isActive && "bg-sidebar-accent",
        (isOver || dragging) && "bg-foreground/10 ring-1 ring-ring ring-inset",
      )}
      onDragOver={(event) => {
        if (!isProjectDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setDragging(false);
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!isProjectDrag(event)) return;
        event.preventDefault();
        const remoteKey = event.dataTransfer.getData(REMOTE_PROJECT_SPACE_DRAG_MIME);
        if (remoteKey) props.onDropRemoteProject(remoteKey, group.spaceId);
        else {
          const projectId = readDraggedProjectId(event);
          if (projectId) props.onDropProject(projectId, group.spaceId);
        }
      }}
    >
      <button
        type="button"
        className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-ui font-medium focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={expanded}
        aria-current={group.isActive || undefined}
        onClick={props.onToggle}
      >
        {group.spaceId && <DisclosureChevron open={expanded} className="text-muted-foreground" />}
        {group.spaceId && <SpaceIcon icon={group.icon} className="size-4 shrink-0" />}
        <span className={cn("truncate", !group.spaceId && "font-normal text-muted-foreground")}>
          {label}
        </span>
        {!group.spaceId && <DisclosureChevron open={expanded} className="text-muted-foreground" />}
      </button>
      <SidebarIconButton
        icon={PlusIcon}
        label={group.spaceId ? add + ", " + group.name : add}
        tooltip={add}
        onClick={props.onAddProject}
      />
    </div>
  );
}

export function SpaceSwitcher(props: SpaceSwitcherProps) {
  const { t } = useTranslation();
  const { spaces, voidSpace, allProjects } = props;
  const [managing, setManaging] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = resolveActiveSpaceId(props.activeSpaceId, spaces);
  const allLabel = t("workspace:allProjects");
  const name = allProjects ? allLabel : spaceDisplayName(active, spaces, voidSpace, t);
  const allShortcut = props.jumpShortcutLabelForTab?.(0);

  return (
    <>
      <Menu modal={false}>
        <MenuTrigger
          ref={trigger}
          aria-label={t("common:spaces") + ", " + name}
          className="flex max-w-full cursor-pointer items-center gap-1 rounded-md text-ui text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{props.sectionHeader ? t("common:spaces") : name}</span>
          <ChevronDownIcon className="size-3.5 shrink-0" />
        </MenuTrigger>
        <ComposerPickerMenuPopup
          align="start"
          className="w-(--anchor-width) min-w-52"
          aria-label={t("common:spaces")}
        >
          <MenuRadioGroup
            value={allProjects ? "" : spaceKey(active)}
            onValueChange={(value) => {
              if (value === "") props.onSelectAllProjects();
              else props.onSelect(spaces.find((space) => space.id === value)?.id ?? null);
            }}
          >
            <MenuRadioItem closeOnClick value="">
              <FoldersIcon className="size-4" />
              <span className="min-w-0 flex-1 truncate">{allLabel}</span>
              {allShortcut && <MenuShortcut>{allShortcut}</MenuShortcut>}
            </MenuRadioItem>
            {[null, ...spaces].map((space, index) => {
              const id = space?.id ?? null;
              const key = spaceKey(id);
              const tone = props.activityBySpaceId.get(id);
              const shortcut = props.jumpShortcutLabelForTab?.(index + 1);
              return (
                <MenuRadioItem key={key} closeOnClick value={key}>
                  <SpaceIcon icon={space?.icon ?? voidSpace.icon} className="size-4" />
                  <span className="min-w-0 flex-1 truncate">{space?.name ?? voidSpace.name}</span>
                  {tone && (
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        SPACE_ACTIVITY_DOT_CLASS_NAME[tone],
                      )}
                    >
                      <span className="sr-only">{t(SPACE_ACTIVITY_LABEL[tone])}</span>
                    </span>
                  )}
                  {shortcut && <MenuShortcut>{shortcut}</MenuShortcut>}
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem onClick={props.onCreate}>
            <PlusIcon className="size-4" />
            {t("workspace:newSpace")}
          </MenuItem>
          <MenuItem onClick={() => setManaging(true)}>
            <SettingsIcon className="size-4" />
            {t("workspace:manageSpaces")}
          </MenuItem>
        </ComposerPickerMenuPopup>
      </Menu>
      <Dialog open={managing} onOpenChange={setManaging}>
        <DialogPopup finalFocus={trigger} className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("workspace:manageSpaces")}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-1">
            {[null, ...spaces].map((space, index) => {
              const item = space ?? voidSpace;
              const edit = space ? t("common:editSpace") : t("common:editNameAndIcon");
              const reset = t("common:resetTo") + " " + DEFAULT_VOID_SPACE.name;
              return (
                <div key={spaceKey(space?.id ?? null)} className="flex items-center gap-1 text-ui">
                  <SpaceIcon icon={item.icon} className="me-1 size-4 shrink-0" />
                  <span className="min-w-0 flex-1 wrap-anywhere">{item.name}</span>
                  {space &&
                    spaces.length > 1 &&
                    ([-1, 1] as const).map((delta) => {
                      const move =
                        delta < 0 ? t("workspace:moveSpaceUp") : t("workspace:moveSpaceDown");
                      const Icon = delta < 0 ? ArrowUpIcon : ArrowDownIcon;
                      const destination = index - 1 + delta;
                      return (
                        <IconButton
                          key={delta}
                          size="icon-sm"
                          label={move + ", " + space.name}
                          tooltip={move}
                          disabled={destination < 0 || destination >= spaces.length}
                          onClick={() =>
                            props.onReorder(
                              arrayMove(
                                spaces.map((entry) => entry.id),
                                index - 1,
                                destination,
                              ),
                              space.id,
                            )
                          }
                        >
                          <Icon />
                        </IconButton>
                      );
                    })}
                  <IconButton
                    size="icon-sm"
                    label={edit + ", " + item.name}
                    tooltip={edit}
                    onClick={() => {
                      setManaging(false);
                      if (space) props.onEdit(space);
                      else props.onEditVoid();
                    }}
                  >
                    <PencilIcon />
                  </IconButton>
                  {space ? (
                    <IconButton
                      size="icon-sm"
                      label={t("common:deleteSpace") + ", " + space.name}
                      tooltip={t("common:deleteSpace")}
                      onClick={() => props.onDelete(space)}
                    >
                      <Trash2 />
                    </IconButton>
                  ) : (
                    (item.name !== DEFAULT_VOID_SPACE.name ||
                      item.icon !== DEFAULT_VOID_SPACE.icon) && (
                      <IconButton
                        size="icon-sm"
                        label={reset}
                        tooltip={reset}
                        onClick={props.onResetVoid}
                      >
                        <ResetIcon />
                      </IconButton>
                    )
                  )}
                </div>
              );
            })}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
