import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import type { ChangeEvent, ComponentProps, KeyboardEvent, ReactNode } from "react";

import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  CommandStatus,
} from "../ui/command";
import {
  PALETTE_GROUP_LABEL_CLASS,
  PALETTE_INPUT_CLASS,
  PALETTE_ITEM_CLASS,
} from "../sidebarSearchPaletteStyles";

export interface EditorActionRow {
  id: string;
  label: string;
  detail?: string | undefined;
  /** Under the label (why it matched). */
  note?: string | undefined;
  /** Rows that share a group sit together, under its name when it has one. */
  group?: { readonly id: string; readonly label?: string; readonly detail?: string } | undefined;
  shortcut?: string | undefined;
  /** Before the label (a status dot). */
  leading?: ReactNode;
  /** After the detail (a status). */
  trailing?: ReactNode;
  run: () => void | Promise<void>;
}

interface EditorActionListProps {
  title: string;
  query: string;
  rows: readonly EditorActionRow[];
  busy: boolean;
  message?: string | null;
  onQueryChange: (query: string) => void;
  onChoose: (row: EditorActionRow) => void;
  onInputKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
}

export function EditorActionPicker({
  open,
  finalFocus,
  onClose,
  ...list
}: EditorActionListProps & {
  open: boolean;
  finalFocus?: ComponentProps<typeof CommandDialogPopup>["finalFocus"];
  onClose: () => void;
}) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <CommandDialogPopup aria-label={list.title} finalFocus={finalFocus}>
        <EditorActionList {...list} />
      </CommandDialogPopup>
    </CommandDialog>
  );
}

/** The picker's input and rows on their own, for a surface that is not a dialog. */
export function EditorActionList({
  title,
  query,
  rows,
  busy,
  message,
  listClassName = "max-h-80 overflow-auto",
  bare = false,
  inputLeading,
  onQueryChange,
  onChoose,
  onInputKeyDown,
}: EditorActionListProps & {
  listClassName?: string;
  /** Drawn like the sidebar's search, for a surface that is nothing but this list. */
  bare?: boolean;
  /** Before the bare input (a way back). */
  inputLeading?: ReactNode;
}) {
  const { t } = useTranslation();
  const renderRow = (row: EditorActionRow, index: number) => (
    <CommandItem
      key={row.id}
      index={index}
      value={row.id}
      className={bare ? cn(PALETTE_ITEM_CLASS, row.note && "py-1") : undefined}
      onClick={() => onChoose(row)}
    >
      {row.leading}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui">{row.label}</span>
        {row.note ? (
          <span className="block truncate text-ui-sm text-muted-foreground">{row.note}</span>
        ) : null}
      </span>
      {row.detail ? (
        <span className="max-w-[55%] truncate text-ui-sm text-muted-foreground">{row.detail}</span>
      ) : null}
      {row.trailing}
      {row.shortcut ? <CommandShortcut>{row.shortcut}</CommandShortcut> : null}
    </CommandItem>
  );
  const input = {
    "aria-label": title,
    placeholder: title,
    value: query,
    onChange: (event: ChangeEvent<HTMLInputElement>) => onQueryChange(event.currentTarget.value),
  };
  const groups = [...new Map(rows.map(({ group }) => [group?.id, group])).values()].map(
    (group) => ({
      group,
      entries: rows.flatMap((row, index) => (row.group?.id === group?.id ? [{ row, index }] : [])),
    }),
  );
  return (
    <Command items={rows.map((row) => row.id)} mode="none">
      {bare ? (
        <div className="flex items-center">
          {inputLeading}
          <AutocompletePrimitive.Input
            autoFocus
            className={cn(PALETTE_INPUT_CLASS, inputLeading ? "ps-1.5" : undefined)}
            onKeyDown={onInputKeyDown}
            {...input}
          />
        </div>
      ) : (
        <CommandInput {...input} />
      )}
      <CommandStatus>
        {busy
          ? t("workspace:editorSearching")
          : (message ?? (rows.length ? null : t("workspace:editorNoResults")))}
      </CommandStatus>
      <CommandList className={listClassName}>
        {groups.map(({ group, entries }) =>
          group === undefined ? (
            entries.map(({ row, index }) => renderRow(row, index))
          ) : (
            <CommandGroup key={group.id}>
              {group.label ? (
                <CommandGroupLabel className={PALETTE_GROUP_LABEL_CLASS}>
                  <span className="truncate">{group.label}</span>
                  {group.detail ? <span className="shrink-0 ps-3">{group.detail}</span> : null}
                </CommandGroupLabel>
              ) : null}
              {entries.map(({ row, index }) => renderRow(row, index))}
            </CommandGroup>
          ),
        )}
      </CommandList>
    </Command>
  );
}
