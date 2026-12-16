import type { TimestampFormat } from "../appSettings";
import {
  liveActivitySection,
  providerContextSections,
  providerHandoffSections,
  toolDetailSections,
  type WorkDetailOutputMeta,
  type WorkDetailSection,
} from "../components/chat/workDetailSections";
import type { t as translateMessage } from "../i18n";
import type { WorkLogEntry } from "../session-logic";
import { formatTimestamp } from "../timestampFormat";
import type { NotchIslandWorkDetail } from "./buildNotchIslandChat";

export interface IslandDetailFormat {
  readonly timestampFormat: TimestampFormat;
  readonly locale: string;
  readonly nowMs: number;
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

const note = (text: string): NotchIslandWorkDetail => ({ format: "text", text });

function pills(meta: WorkDetailOutputMeta | null) {
  return {
    ...(meta?.exitCode ? { badge: meta.exitCode } : {}),
    ...(meta?.truncated ? { warning: meta.truncated } : {}),
  };
}

function titled(title: string, blocks: NotchIslandWorkDetail[]): NotchIslandWorkDetail[] {
  return blocks.map((block, index) => (index === 0 ? { ...block, title } : block));
}

function outputBlocks(
  section: Extract<WorkDetailSection, { kind: "output" }>,
): NotchIslandWorkDetail[] {
  const blocks = section.blocks.map(
    (block): NotchIslandWorkDetail => ({
      format: "code",
      text: block.text,
      ...(block.label ? { header: block.label } : {}),
      ...(block.tone === "error" ? { tone: "error" } : {}),
    }),
  );
  const last = blocks.pop();
  if (last) blocks.push({ ...last, ...pills(section.meta) });
  else {
    blocks.push(
      note([section.meta?.exitCode, section.meta?.truncated].filter(Boolean).join(" · ")),
    );
  }
  return titled(section.title, blocks);
}

function islandBlocks(section: WorkDetailSection): NotchIslandWorkDetail[] {
  switch (section.kind) {
    case "fields":
      return [
        {
          format: "fields",
          ...(section.title ? { title: section.title } : {}),
          text: section.fields.map((field) => `${field.label}\t${oneLine(field.value)}`).join("\n"),
        },
      ];
    case "calls":
      return [
        {
          format: "fields",
          title: section.title,
          text: section.calls.map((call) => `${call.tool}\t${call.status ?? ""}`).join("\n"),
        },
      ];
    case "command":
      return [{ format: "code", text: section.transcript, ...pills(section.meta) }];
    case "files":
      return [{ format: "files", title: section.title, text: section.files.join("\n") }];
    case "diff":
      return [{ format: "diff", title: section.title, text: section.diff }];
    case "diff-unavailable":
      return [{ format: "text", title: section.title, text: section.text }];
    case "edits":
      return titled(
        section.title,
        section.edits.flatMap((edit): NotchIslandWorkDetail[] => [
          ...(edit.path ? [{ format: "files" as const, text: edit.path }] : []),
          ...(edit.before?.text
            ? [
                {
                  format: "code" as const,
                  header: edit.before.label,
                  tone: "removed" as const,
                  text: edit.before.text,
                },
              ]
            : []),
          ...(edit.after?.text
            ? [
                {
                  format: "code" as const,
                  header: edit.after.label,
                  tone: "added" as const,
                  text: edit.after.text,
                },
              ]
            : []),
        ]),
      );
    case "code":
      return [
        { format: "code", title: section.title, text: section.text },
        ...(section.hint ? [note(section.hint)] : []),
      ];
    case "output":
      return outputBlocks(section);
  }
}

function entrySections(
  entry: WorkLogEntry,
  t: typeof translateMessage,
  format: IslandDetailFormat,
): WorkDetailSection[] {
  if (entry.providerContextLifecycle) {
    return providerContextSections(entry.providerContextLifecycle, t, format.locale);
  }
  if (entry.providerHandoff)
    return providerHandoffSections(entry.providerHandoff, t, format.locale);
  return [
    ...(entry.liveActivity
      ? [
          liveActivitySection(
            entry.liveActivity,
            format.nowMs,
            t,
            format.timestampFormat,
            format.locale,
          ),
        ]
      : []),
    ...toolDetailSections(entry.toolDetails, entry.nestedToolCalls, t),
  ];
}

export function describeIslandWorkDetails(
  entry: WorkLogEntry,
  t: typeof translateMessage,
  format: IslandDetailFormat,
): NotchIslandWorkDetail[] {
  const blocks: NotchIslandWorkDetail[] = entry.monitorNotification
    ? [
        {
          format: "code",
          header: formatTimestamp(entry.createdAt, format.timestampFormat, format.locale),
          text: entry.monitorNotification.output,
        },
      ]
    : entrySections(entry, t, format).flatMap(islandBlocks);
  const shown = blocks.filter((block) => block.text.trim().length > 0);
  return shown.length > 0 ? shown : [note(t("chat:toolCallDetails_noPayload"))];
}
