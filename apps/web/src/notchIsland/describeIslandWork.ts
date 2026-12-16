import { isCodexActivityStatusWorkEntry } from "../components/chat/agentActivity.logic";
import {
  workEntryDisplayParts,
  workEntryFailureMetaText,
  workEntryLeftIcon,
  workEntryProseText,
} from "../components/chat/TimelineWorkEntryRow";
import { multiFileEditLabel } from "../components/chat/toolCallGroup.logic";
import { basenameOfPath } from "../file-icons";
import type { t as translateMessage } from "../i18n";
import { fileDiffStatsByPath, resolveFileDiffStatByChangedPath } from "../lib/diffTheme";
import { BackgroundTrayIcon, BotIcon, PencilIcon } from "../lib/icons";
import { deriveLiteralCommand } from "../lib/toolCallLabel";
import { isFileChangeWorkLogEntry, type WorkLogEntry } from "../session-logic";
import type { NotchIslandWorkLine } from "./buildNotchIslandChat";
import { workIconMarkup } from "./workIconMarkup";

export function describeIslandWork(
  entry: WorkLogEntry,
  t: typeof translateMessage,
): NotchIslandWorkLine[] {
  if (entry.subagentRun) {
    return [
      {
        text: t("chat:subagentsCreated", { count: entry.subagents?.length ?? 1 }),
        icon: workIconMarkup(BotIcon),
      },
    ];
  }
  const { backgroundTask } = entry;
  if (backgroundTask) {
    const command = backgroundTask.command ? deriveLiteralCommand(backgroundTask.command) : null;
    return [
      {
        text: command ?? backgroundTask.description ?? t("chat:backgroundTask"),
        icon: workIconMarkup(BackgroundTrayIcon),
      },
    ];
  }
  const changedFiles = isFileChangeWorkLogEntry(entry) ? (entry.changedFiles ?? []) : [];
  if (changedFiles.length > 0) {
    const stats = fileDiffStatsByPath(entry.toolDetails?.diff);
    return changedFiles.map((path) => {
      const stat = resolveFileDiffStatByChangedPath(stats, path, changedFiles.length);
      return {
        text: `${t("chat:timeline_edited")} ${basenameOfPath(path)}`,
        icon: workIconMarkup(PencilIcon),
        added: stat?.additions ?? 0,
        removed: stat?.deletions ?? 0,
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
