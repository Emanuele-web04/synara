import {
  isAgentActivityWorkEntry,
  isCodexActivityStatusWorkEntry,
} from "../components/chat/agentActivity.logic";
import {
  workEntryDiffStats,
  workEntryDisplayParts,
  workEntryFailureMetaText,
  workEntryHasInlineDetails,
  workEntryLeftIcon,
  workEntryProseText,
  workEntryReadFilePath,
} from "../components/chat/TimelineWorkEntryRow";
import { backgroundTaskSubject } from "../components/chat/backgroundTaskRow.logic";
import { multiFileEditLabel } from "../components/chat/toolCallGroup.logic";
import { basenameOfPath } from "../file-icons";
import type { t as translateMessage } from "../i18n";
import { resolveFileDiffStatByChangedPath } from "../lib/diffTheme";
import { BackgroundTrayIcon, BotIcon, PencilIcon } from "../lib/icons";
import { isFileChangeWorkLogEntry, type WorkLogEntry } from "../session-logic";
import type { NotchIslandWorkLine } from "./buildNotchIslandChat";
import { describeIslandWorkDetails, type IslandDetailFormat } from "./describeIslandWorkDetails";
import { workIconMarkup } from "./workIconMarkup";

export function describeIslandWork(
  entry: WorkLogEntry,
  t: typeof translateMessage,
  format: IslandDetailFormat,
): NotchIslandWorkLine[] {
  if (entry.subagentRun) {
    return [
      {
        text: t("chat:subagentsCreated", { count: entry.subagents?.length ?? 1 }),
        icon: workIconMarkup(BotIcon),
      },
    ];
  }
  if (entry.backgroundTask) {
    return [
      {
        text: backgroundTaskSubject(entry.backgroundTask, t),
        icon: workIconMarkup(BackgroundTrayIcon),
      },
    ];
  }
  const opens =
    !isAgentActivityWorkEntry(entry) &&
    workEntryHasInlineDetails(entry, workEntryReadFilePath(entry) !== null);
  const details = opens ? { details: () => describeIslandWorkDetails(entry, t, format) } : {};
  const changedFiles = isFileChangeWorkLogEntry(entry) ? (entry.changedFiles ?? []) : [];
  if (changedFiles.length > 0) {
    const stats = workEntryDiffStats(entry);
    return changedFiles.map((path) => {
      const stat = resolveFileDiffStatByChangedPath(stats, path, changedFiles.length);
      return {
        text: `${t("chat:timeline_edited")} ${basenameOfPath(path)}`,
        icon: workIconMarkup(PencilIcon),
        added: stat?.additions ?? 0,
        removed: stat?.deletions ?? 0,
        ...details,
      };
    });
  }
  const { displayText } = workEntryDisplayParts(entry, t);
  const prose = workEntryProseText(entry, displayText);
  if (prose !== null) return [{ text: prose, prose: true }];
  return [
    {
      text: displayText,
      icon: isCodexActivityStatusWorkEntry(entry) ? null : workIconMarkup(workEntryLeftIcon(entry)),
      failure: workEntryFailureMetaText(entry),
      ...details,
    },
  ];
}

export function describeLiveIslandWork(
  entry: WorkLogEntry,
  t: typeof translateMessage,
): NotchIslandWorkLine {
  return {
    text: multiFileEditLabel(entry, t) ?? workEntryDisplayParts(entry, t).displayText,
    icon: workIconMarkup(workEntryLeftIcon(entry)),
    failure: workEntryFailureMetaText(entry),
  };
}
