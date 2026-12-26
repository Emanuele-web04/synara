import { useState, type ReactElement } from "react";

import {
  INFINITY_MAX_ZOOM,
  INFINITY_MIN_ZOOM,
  INFINITY_ZOOM_STEPS,
  infinityDesktopStatusPill,
  infinityTidyOrder,
  isSameInfinityZoom,
  type InfinityDesktop,
  type InfinityTidyMode,
} from "~/infinity.logic";
import { infinityShortcutLabel } from "~/infinityShortcuts";
import { useInfinityStore } from "~/infinityStore";
import { useTranslation } from "~/i18n";
import { contextMenuGroup } from "~/lib/contextMenuGroup";
import { ChevronDownIcon, MinusSignIcon, PlusSignIcon } from "~/lib/icons";
import { formatZoomPercent } from "~/lib/pdf/pdfZoom";
import { cn } from "~/lib/utils";
import { readNativeApi } from "~/nativeApi";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import { ZoomPercent } from "../canvas/editor/CanvasToolbar";
import { ShortcutTooltip } from "../canvas/editor/ShortcutTooltip";
import { SurfaceTabStrip } from "../chat/chatHeaderControls";
import { ComposerPickerMenuPopup } from "../chat/ComposerPickerMenuPopup";
import { RenameDialog } from "../RenameDialog";
import { Button } from "../ui/button";
import {
  Menu,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../ui/menu";
import { StatusDot } from "../ui/status-chip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { deleteInfinityDesktopWithUndo } from "./infinityUndo";
import type { InfinityCameraApi } from "./useInfinityCamera";
import { readInfinityTidyInput, useInfinityStatusPills } from "./useInfinityThreads";

export function ControlTooltip({
  label,
  shortcut,
  side,
  trigger,
}: {
  label: string;
  shortcut?: string | null | undefined;
  side: "top" | "bottom";
  trigger: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={trigger} />
      <TooltipPopup side={side} sideOffset={6}>
        <ShortcutTooltip label={label} shortcut={shortcut} />
      </TooltipPopup>
    </Tooltip>
  );
}

/** Tidy up: the desktop's panes (as they are now) laid out in the chosen order. */
function tidyDesktop(desktopId: string, mode: InfinityTidyMode): void {
  const store = useInfinityStore.getState();
  const desktop = store.desktops.find((entry) => entry.id === desktopId);
  if (!desktop) return;
  const input = readInfinityTidyInput(desktop.panes.map((pane) => pane.threadId));
  store.tidyDesktop(desktopId, infinityTidyOrder(desktop.panes, mode, input), mode === "stacked");
}

/**
 * A desktop's chip: name and pane count, and a dot in the colour of its most pressing thread
 * status, as on the minimap. Its context menu renames, tidies up or deletes it.
 */
function DesktopChip({
  desktop,
  active,
  canDelete,
  onRename,
}: {
  desktop: InfinityDesktop;
  active: boolean;
  canDelete: boolean;
  onRename: (desktopId: string) => void;
}) {
  const { t } = useTranslation();
  const setActiveDesktop = useInfinityStore((state) => state.setActiveDesktop);
  const pills = useInfinityStatusPills(desktop.panes.map((pane) => pane.threadId));
  const statusPill = infinityDesktopStatusPill(pills);
  const openMenu = (event: React.MouseEvent) => {
    const api = readNativeApi();
    if (!api) return;
    event.preventDefault();
    void api.contextMenu
      .show(
        [
          { id: "rename", label: t("workspace:infinityRenameDesktop") },
          // The ways to tidy up share one row (compact menus): a submenu of orders.
          ...(desktop.panes.length > 1
            ? contextMenuGroup<string>({ id: "tidy", label: t("workspace:infinityTidyUp") }, [
                { id: "tidy:compact", label: t("workspace:infinityTidyCompact") },
                { id: "tidy:stacked", label: t("workspace:infinityTidyStacked") },
                { id: "tidy:status", label: t("workspace:infinityTidyByStatus") },
                { id: "tidy:recent", label: t("workspace:infinityTidyByRecent") },
              ])
            : []),
          ...(canDelete
            ? [
                {
                  id: "delete",
                  label: t("workspace:infinityDeleteDesktop"),
                  destructive: true,
                  separatorBefore: true,
                },
              ]
            : []),
        ],
        { x: event.clientX, y: event.clientY },
      )
      .then((clicked) => {
        if (clicked === "rename") onRename(desktop.id);
        // Deleting only removes the layout: every chat on it stays where it is.
        else if (clicked === "delete") deleteInfinityDesktopWithUndo(desktop.id);
        else if (clicked?.startsWith("tidy:")) {
          tidyDesktop(desktop.id, clicked.slice(5) as InfinityTidyMode);
        }
      });
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-current={active ? "true" : undefined}
      data-surface-tab-active={active ? "" : undefined}
      aria-label={`${desktop.name}, ${t("workspace:infinityDesktopPaneCount", { count: desktop.panes.length })}`}
      className={cn(
        "min-w-0 max-w-48 shrink-0 gap-1.5 rounded-full px-2.5 text-ui-sm",
        active &&
          "bg-[var(--color-background-button-secondary)] text-[var(--color-text-foreground)]",
      )}
      onClick={() => setActiveDesktop(desktop.id)}
      onDoubleClick={() => onRename(desktop.id)}
      onContextMenu={openMenu}
    >
      {statusPill ? (
        <StatusDot
          data-infinity-desktop-status={statusPill.label}
          className={statusPill.dotClass}
        />
      ) : null}
      {/* A narrow top bar shows a desktop by its count alone; the name is its label. */}
      <span className="min-w-0 truncate @max-[44rem]:hidden">{desktop.name}</span>
      <span className={cn("tabular-nums", MUTED_LABEL_TEXT_CLASS_NAME)}>
        {desktop.panes.length}
      </span>
    </Button>
  );
}

export function InfinityDesktopPager() {
  const { t } = useTranslation();
  const desktops = useInfinityStore((state) => state.desktops);
  const activeDesktopId = useInfinityStore((state) => state.activeDesktopId);
  const addDesktop = useInfinityStore((state) => state.addDesktop);
  const renameDesktop = useInfinityStore((state) => state.renameDesktop);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const renaming = desktops.find((desktop) => desktop.id === renamingId) ?? null;
  return (
    <div
      role="group"
      aria-label={t("workspace:infinityDesktops")}
      className="flex min-w-0 max-w-[65cqw] items-center gap-0.5"
    >
      <SurfaceTabStrip activeKey={activeDesktopId} className="gap-0.5">
        {desktops.map((desktop) => (
          <DesktopChip
            key={desktop.id}
            desktop={desktop}
            active={desktop.id === activeDesktopId}
            canDelete={desktops.length > 1}
            onRename={setRenamingId}
          />
        ))}
      </SurfaceTabStrip>
      <ControlTooltip
        label={t("workspace:infinityAddDesktop")}
        side="bottom"
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0 rounded-full"
            aria-label={t("workspace:infinityAddDesktop")}
            onClick={() => addDesktop()}
          >
            <PlusSignIcon />
          </Button>
        }
      />
      <RenameDialog
        open={renaming !== null}
        title={t("workspace:infinityRenameDesktop")}
        description={t("workspace:infinityRenameDesktopDescription")}
        initialValue={renaming?.name ?? ""}
        onOpenChange={(open) => {
          if (!open) setRenamingId(null);
        }}
        onSave={(name) => {
          if (renaming) renameDesktop(renaming.id, name);
          setRenamingId(null);
        }}
      />
    </div>
  );
}

/** "− 100% ▾ +": the zoom steps, the zoom menu (100%, fit all, zoom to the pane). */
export function InfinityZoomControls({
  camera,
  desktop,
}: {
  camera: InfinityCameraApi;
  desktop: InfinityDesktop;
}) {
  const { t } = useTranslation();
  const zoom = camera.committed.zoom;
  const focused = desktop.panes.find((pane) => pane.id === desktop.focusedPaneId) ?? null;
  const currentStep = INFINITY_ZOOM_STEPS.find((step) => isSameInfinityZoom(step, zoom));
  return (
    <div
      role="group"
      aria-label={t("workspace:canvasZoomLevel")}
      data-infinity-zoom=""
      className="flex shrink-0 items-center gap-0.5 text-ui-sm"
    >
      <ControlTooltip
        label={t("common:viewerToolbar_zoomOut")}
        shortcut={infinityShortcutLabel("zoomOut")}
        side="top"
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={t("common:viewerToolbar_zoomOut")}
            disabled={zoom <= INFINITY_MIN_ZOOM + 0.001}
            onClick={() => camera.zoomStep(-1)}
          >
            <MinusSignIcon />
          </Button>
        }
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className="gap-1 rounded-full px-2 text-ui-sm tabular-nums"
              aria-label={t("workspace:canvasZoomLevel")}
            />
          }
        >
          <ZoomPercent camera={camera.live} zoom={zoom} />
          <ChevronDownIcon aria-hidden className="size-3 text-muted-foreground" />
        </MenuTrigger>
        <ComposerPickerMenuPopup align="end" side="top" className="w-56">
          <MenuRadioGroup
            value={currentStep === undefined ? "" : String(currentStep)}
            onValueChange={(value) => camera.zoomTo(Number(value))}
          >
            {INFINITY_ZOOM_STEPS.map((step) => (
              <MenuRadioItem key={step} value={String(step)} closeOnClick>
                <span className="tabular-nums">{formatZoomPercent(step)}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          <MenuSeparator />
          <MenuItem onClick={() => camera.zoomTo(1)}>
            {t("workspace:canvasZoom100")}
            <MenuShortcut>{infinityShortcutLabel("actualSize")}</MenuShortcut>
          </MenuItem>
          <MenuItem disabled={desktop.panes.length === 0} onClick={() => camera.fitAll()}>
            {t("workspace:infinityZoomToFitAll")}
            <MenuShortcut>{infinityShortcutLabel("fitAll")}</MenuShortcut>
          </MenuItem>
          <MenuItem
            disabled={!focused}
            onClick={() => {
              if (focused) camera.zoomToPane(focused);
            }}
          >
            {t("workspace:infinityZoomToPane")}
            <MenuShortcut>{infinityShortcutLabel("zoomToPane")}</MenuShortcut>
          </MenuItem>
        </ComposerPickerMenuPopup>
      </Menu>
      <ControlTooltip
        label={t("common:viewerToolbar_zoomIn")}
        shortcut={infinityShortcutLabel("zoomIn")}
        side="top"
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={t("common:viewerToolbar_zoomIn")}
            disabled={zoom >= INFINITY_MAX_ZOOM - 0.001}
            onClick={() => camera.zoomStep(1)}
          >
            <PlusSignIcon />
          </Button>
        }
      />
    </div>
  );
}
