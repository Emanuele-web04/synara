import type { ThreadId } from "@synara/contracts";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useTranslation } from "~/i18n";
import { infinityPanesInReadingOrder } from "~/infinity.logic";
import { useInfinityStore } from "~/infinityStore";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import { EditorActionPicker, type EditorActionRow } from "../codeEditor/EditorActionPicker";
import { THREAD_STATUS_LABEL_KEYS } from "../Sidebar.logic";
import { StatusDot } from "../ui/status-chip";
import { useInfinityStatusPills } from "./useInfinityThreads";

interface PaneEntry {
  readonly desktopId: string;
  readonly desktopName: string;
  readonly paneId: string;
  readonly threadId: ThreadId;
}

const NO_ENTRIES: readonly PaneEntry[] = [];

export function InfinitySearchPicker({
  open,
  onClose,
  onChoose,
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (desktopId: string, paneId: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const desktops = useInfinityStore((state) => state.desktops);
  const activeDesktopId = useInfinityStore((state) => state.activeDesktopId);
  // Only while open: closed, the picker reads nothing.
  const entries = useMemo<readonly PaneEntry[]>(() => {
    if (!open) return NO_ENTRIES;
    const active = desktops.find((desktop) => desktop.id === activeDesktopId);
    const ordered = active
      ? [active, ...desktops.filter((desktop) => desktop.id !== activeDesktopId)]
      : desktops;
    return ordered.flatMap((desktop) =>
      infinityPanesInReadingOrder(desktop.panes).map((pane) => ({
        desktopId: desktop.id,
        desktopName: desktop.name,
        paneId: pane.id,
        threadId: pane.threadId,
      })),
    );
  }, [activeDesktopId, desktops, open]);
  const threadIds = useMemo(() => entries.map((entry) => entry.threadId), [entries]);
  const shellTitles = useStore(
    useShallow((state) =>
      threadIds.map((threadId) => state.threadShellById?.[threadId]?.title ?? null),
    ),
  );
  const drafts = useComposerDraftStore(
    useShallow((state) =>
      threadIds.map((threadId) => state.draftThreadsByThreadId[threadId] !== undefined),
    ),
  );
  const pills = useInfinityStatusPills(threadIds);

  const needle = query.trim().toLowerCase();
  const rows: EditorActionRow[] = [];
  entries.forEach((entry, index) => {
    const title =
      shellTitles[index] ??
      (drafts[index] ? t("workspace:sections_newChat") : t("workspace:infinityPaneUnavailable"));
    if (
      needle &&
      !title.toLowerCase().includes(needle) &&
      !entry.desktopName.toLowerCase().includes(needle)
    ) {
      return;
    }
    const pill = pills[index] ?? null;
    rows.push({
      id: `${entry.desktopId}:${entry.paneId}`,
      label: title,
      detail: entry.desktopName,
      // A dot for every row, transparent without a status, so the titles line up.
      leading: <StatusDot className={pill ? pill.dotClass : "bg-transparent"} />,
      trailing: pill ? (
        <span className={cn("shrink-0 text-ui-sm", pill.colorClass)}>
          {t(THREAD_STATUS_LABEL_KEYS[pill.label])}
        </span>
      ) : null,
      run: () => onChoose(entry.desktopId, entry.paneId),
    });
  });

  return (
    <EditorActionPicker
      open={open}
      title={t("workspace:infinitySearchPanes")}
      query={query}
      rows={rows}
      busy={false}
      onQueryChange={setQuery}
      onClose={() => {
        setQuery("");
        onClose();
      }}
      onChoose={(row) => {
        setQuery("");
        void row.run();
      }}
    />
  );
}
