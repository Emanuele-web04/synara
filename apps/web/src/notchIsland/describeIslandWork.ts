import {
  isAgentActivityWorkEntry,
  isCodexActivityStatusWorkEntry,
} from "../components/chat/agentActivity.logic";
import {
  workEntryDisplayParts,
  workEntryFailureMetaText,
  workEntryHasInlineDetails,
  workEntryLeftIcon,
  workEntryProseText,
  workEntryReadFilePath,
} from "../components/chat/TimelineWorkEntryRow";
import { multiFileEditLabel } from "../components/chat/toolCallGroup.logic";
import { basenameOfPath } from "../file-icons";
import type { t as translateMessage } from "../i18n";
import { fileDiffStatsByPath, resolveFileDiffStatByChangedPath } from "../lib/diffTheme";
import { BackgroundTrayIcon, BotIcon, PencilIcon } from "../lib/icons";
import { deriveLiteralCommand } from "../lib/toolCallLabel";
import { isFileChangeWorkLogEntry, type WorkLogEntry } from "../session-logic";
import type { NotchIslandWorkLine } from "./buildNotchIslandChat";
import { describeIslandWorkDetails, type IslandDetailFormat } from "./describeIslandWorkDetails";
import { workIconMarkup } from "./workIconMarkup";

/** Entries the app draws as a card of their own, with nothing to open inline. */
function isCardEntry(entry: WorkLogEntry): boolean {
  return Boolean(
    entry.computerSetupRequired ||
    entry.computerControlDenied ||
    (entry.taskList?.length ?? 0) > 0 ||
    entry.secretRequest ||
    entry.connectorProposalId ||
    entry.automation,
  );
}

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
  const opens =
    !isCardEntry(entry) &&
    !isAgentActivityWorkEntry(entry) &&
    workEntryHasInlineDetails(entry, workEntryReadFilePath(entry) !== null);
  const details = opens ? { details: () => describeIslandWorkDetails(entry, t, format) } : {};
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
