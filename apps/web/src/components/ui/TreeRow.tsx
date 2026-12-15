import { useRef, type ComponentProps, type DragEvent, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import {
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_FOCUS_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
  SIDEBAR_ROW_RADIUS_CLASS_NAME,
  SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME,
} from "~/sidebarRowStyles";
import { DisclosureChevron } from "./DisclosureChevron";
import { Input } from "./input";
import { isImeComposingKeyEvent } from "~/lib/keyboardEvents";

const TREE_ROW_BASE_INDENT_PX = 4;
const TREE_ROW_DEPTH_INDENT_PX = 14;
const TREE_ROW_DISCLOSURE_LANE_PX = 16;

export function treeRowIndent(depth: number, step = TREE_ROW_DEPTH_INDENT_PX): number {
  return TREE_ROW_BASE_INDENT_PX + depth * step;
}

export const TREE_ROW_REVEAL_CLASS_NAME =
  "opacity-0 group-hover/tree-row:opacity-100 group-focus-visible/tree-row:opacity-100 focus-visible:opacity-100";

export const TREE_SECTION_LABEL_CLASS_NAME = cn(
  "text-ui-sm font-normal",
  SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME,
);

const TREE_ROW_TINT_CLASS_NAME = "bg-[var(--color-background-button-secondary-hover)]";
const TREE_ROW_HOVERED_CLASS_NAME =
  "bg-[var(--sidebar-accent)] text-[var(--sidebar-accent-foreground)]";

type TreeRowDisclosure = { open: boolean; onToggle: (deep?: boolean) => void };

export type TreeRowRun = "start" | "middle" | "end";

const RUN_CORNER_CLASS_NAMES: Record<TreeRowRun, string> = {
  start: "rounded-b-none",
  middle: "rounded-none",
  end: "rounded-t-none",
};

export function TreeRow({
  indent,
  selected = false,
  tinted = false,
  hovered = false,
  run,
  actionsPinned = false,
  muted = false,
  disclosure,
  icon,
  iconClassName,
  label,
  labelClassName,
  editor,
  actions,
  drop = null,
  dropIndent,
  onIconDoubleClick,
  className,
  style,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  indent: number;
  selected?: boolean | undefined;
  tinted?: boolean | undefined;
  hovered?: boolean | undefined;
  run?: TreeRowRun | undefined;
  muted?: boolean | undefined;
  disclosure?: TreeRowDisclosure | null | undefined;
  icon?: ReactNode;
  iconClassName?: string | undefined;
  label: ReactNode;
  labelClassName?: string | undefined;
  editor?: ReactNode;
  actions?: ReactNode;
  actionsPinned?: boolean | undefined;
  drop?: "before" | "after" | "inside" | null | undefined;
  dropIndent?: number | undefined;
  onIconDoubleClick?: (() => void) | undefined;
}) {
  const glyphTone = selected ? "text-foreground" : "text-muted-foreground";
  return (
    <div
      {...props}
      data-hovered={hovered || undefined}
      className={cn(
        "group/tree-row relative mx-2 flex h-7 shrink-0 cursor-default select-none items-center pe-1 text-ui-sm",
        SIDEBAR_ROW_RADIUS_CLASS_NAME,
        SIDEBAR_ROW_FOCUS_CLASS_NAME,
        selected
          ? SIDEBAR_ROW_ACTIVE_CLASS_NAME
          : tinted
            ? cn("text-foreground", TREE_ROW_TINT_CLASS_NAME)
            : cn(
                SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
                SIDEBAR_ROW_HOVER_CLASS_NAME,
                hovered && TREE_ROW_HOVERED_CLASS_NAME,
              ),
        run && RUN_CORNER_CLASS_NAMES[run],
        drop === "inside" && "ring-1 ring-inset ring-ring",
        className,
      )}
      style={{ ...style, paddingInlineStart: indent }}
    >
      {drop === "before" || drop === "after" ? (
        <span
          aria-hidden
          data-tree-row-drop={drop}
          className={cn(
            "pointer-events-none absolute end-0 z-10 h-0.5 bg-foreground",
            drop === "before" ? "-top-px" : "-bottom-px",
          )}
          style={{
            insetInlineStart:
              (dropIndent ?? indent) + (disclosure === undefined ? 0 : TREE_ROW_DISCLOSURE_LANE_PX),
          }}
        />
      ) : null}
      {disclosure === undefined ? null : (
        <span
          className={cn(
            "flex h-full w-4 shrink-0 items-center justify-center",
            muted && "opacity-50",
          )}
        >
          {disclosure ? (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden
              className="flex size-4 items-center justify-center"
              onClick={(event) => {
                event.stopPropagation();
                disclosure.onToggle(event.altKey);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <DisclosureChevron
                open={disclosure.open}
                className={cn("size-3", selected ? "text-foreground" : "text-muted-foreground")}
              />
            </button>
          ) : null}
        </span>
      )}
      <span
        data-tree-row-icon=""
        onDoubleClick={
          onIconDoubleClick
            ? (event) => {
                event.stopPropagation();
                onIconDoubleClick();
              }
            : undefined
        }
        className={cn(
          "flex size-4 shrink-0 items-center justify-center",
          glyphTone,
          iconClassName,
          muted && "opacity-50",
        )}
      >
        {icon}
      </span>
      {editor ?? (
        <span
          data-tree-row-label=""
          className={cn(
            "ms-1.5 min-w-0 flex-1 truncate",
            actions
              ? actionsPinned
                ? "me-[3.25rem]"
                : "group-focus-within/tree-row:me-[3.25rem] group-hover/tree-row:me-[3.25rem]"
              : null,
            muted && "opacity-40",
            labelClassName,
          )}
        >
          {label}
        </span>
      )}
      {actions === undefined || actions === null || editor ? null : (
        <span
          className="absolute inset-y-0 end-1 flex w-12 items-center justify-end"
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {actions}
        </span>
      )}
    </div>
  );
}

export function TreeRowRenameInput({
  defaultValue,
  label,
  maxLength,
  onCommit,
  onCancel,
  onTab,
  onDone,
}: {
  defaultValue: string;
  label: string;
  maxLength?: number | undefined;
  onCommit: (value: string) => void;
  onCancel: () => void;
  onTab?: ((backward: boolean) => void) | undefined;
  onDone?: (() => void) | undefined;
}) {
  const cancelled = useRef(false);
  return (
    <Input
      nativeInput
      size="xs"
      autoFocus
      defaultValue={defaultValue}
      aria-label={label}
      maxLength={maxLength}
      className="ms-0.5 min-w-0 flex-1"
      onFocus={(event) => event.currentTarget.select()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          if (isImeComposingKeyEvent(event.nativeEvent)) return;
          event.currentTarget.blur();
          onDone?.();
        } else if (event.key === "Tab" && onTab) {
          event.preventDefault();
          cancelled.current = true;
          onCommit(event.currentTarget.value);
          onTab(event.shiftKey);
        } else if (event.key === "Escape") {
          cancelled.current = true;
          onCancel();
          onDone?.();
        }
      }}
      onBlur={(event) => {
        if (cancelled.current) return;
        onCommit(event.currentTarget.value);
      }}
    />
  );
}

export function TreeSectionHeader({
  title,
  className,
  disclosure,
  children,
}: {
  title: string;
  className?: string | undefined;
  disclosure?: TreeRowDisclosure | undefined;
  children?: ReactNode;
}) {
  const heading = <h2 className={cn("truncate", TREE_SECTION_LABEL_CLASS_NAME)}>{title}</h2>;
  return (
    <div
      className={cn("flex h-8 shrink-0 items-center justify-between gap-2 ps-3 pe-3", className)}
    >
      {disclosure ? (
        <button
          type="button"
          aria-expanded={disclosure.open}
          className={cn(
            "-ms-1 flex h-6 min-w-0 items-center gap-1 rounded-md px-1 text-start",
            SIDEBAR_ROW_FOCUS_CLASS_NAME,
          )}
          onClick={() => disclosure.onToggle()}
        >
          {heading}
          <DisclosureChevron
            open={disclosure.open}
            className={cn("size-3", SIDEBAR_SECTION_LABEL_TONE_CLASS_NAME)}
          />
        </button>
      ) : (
        heading
      )}
      {children}
    </div>
  );
}

export function setTreeRowDragImage(event: DragEvent<HTMLElement>) {
  const row = event.currentTarget;
  const ghost = document.createElement("div");
  ghost.className =
    "pointer-events-none fixed -top-96 left-0 flex h-6 items-center gap-1.5 rounded-md border border-border bg-popover ps-1.5 pe-2 text-ui-sm text-popover-foreground shadow-md";
  const icon = row.querySelector("[data-tree-row-icon]")?.cloneNode(true);
  if (icon instanceof HTMLElement) {
    icon.style.color = "var(--muted-foreground)";
    ghost.append(icon);
  }
  const label = document.createElement("span");
  label.className = "whitespace-pre";
  label.textContent = row.querySelector("[data-tree-row-label]")?.textContent ?? "";
  ghost.append(label);
  document.body.append(ghost);
  event.dataTransfer.setDragImage(ghost, 10, 11);
  setTimeout(() => ghost.remove(), 0);
}
