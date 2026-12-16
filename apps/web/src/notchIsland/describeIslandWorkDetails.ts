import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";

import type { TimestampFormat } from "../appSettings";
import {
  providerContextLifecycleReasonLabel,
  providerModelLabel,
} from "../components/chat/TimelineWorkEntryRow";
import type { t as translateMessage } from "../i18n";
import {
  formatLiveActivityElapsed,
  formatLiveActivityProgress,
  formatLiveActivityStateLabel,
} from "../lib/liveActivityPresentation";
import type { WorkLogToolDetails, WorkLogToolOutputDetails } from "../lib/toolCallDetails";
import { formatShellTranscript } from "../lib/toolCallDetailsFormatting";
import type { WorkLogEntry } from "../session-logic";
import { formatTimestamp } from "../timestampFormat";
import type { NotchIslandWorkDetail } from "./buildNotchIslandChat";

export interface IslandDetailFormat {
  readonly timestampFormat: TimestampFormat;
  readonly locale: string;
  readonly nowMs: number;
}

type Translate = typeof translateMessage;
type Field = readonly [label: string, value: string | null | undefined];

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

function fields(entries: ReadonlyArray<Field>, title?: string): NotchIslandWorkDetail {
  return {
    format: "fields",
    ...(title ? { title } : {}),
    text: entries
      .flatMap(([label, value]) => (value ? [`${label}\t${oneLine(value)}`] : []))
      .join("\n"),
  };
}

function code(
  text: string,
  options: Omit<NotchIslandWorkDetail, "format" | "text"> = {},
): NotchIslandWorkDetail {
  return { format: "code", text, ...options };
}

const note = (text: string): NotchIslandWorkDetail => ({ format: "text", text });

function titled(title: string, blocks: NotchIslandWorkDetail[]): NotchIslandWorkDetail[] {
  return blocks.map((block, index) => (index === 0 ? { ...block, title } : block));
}

function outputMeta(output: WorkLogToolOutputDetails | undefined, t: Translate) {
  return {
    ...(output?.exitCode === undefined
      ? {}
      : { badge: `${t("chat:exitCode")} ${output.exitCode}` }),
    ...(output?.truncated ? { warning: t("chat:toolCallDetails_truncated") } : {}),
  };
}

function outputBlocks(output: WorkLogToolOutputDetails, t: Translate): NotchIslandWorkDetail[] {
  const blocks = [
    ...(output.output ? [code(output.output)] : []),
    ...(output.stdout ? [code(output.stdout, { header: t("chat:toolCallDetails_stdout") })] : []),
    ...(output.stderr
      ? [code(output.stderr, { header: t("chat:toolCallDetails_stderr"), tone: "error" })]
      : []),
  ];
  const meta = outputMeta(output, t);
  const last = blocks.pop();
  blocks.push(
    last ? { ...last, ...meta } : note([meta.badge, meta.warning].filter(Boolean).join(" · ")),
  );
  return titled(t("chat:toolCallDetails_outputSection"), blocks);
}

function editBlocks(
  edits: NonNullable<WorkLogToolDetails["edits"]>,
  t: Translate,
): NotchIslandWorkDetail[] {
  return titled(
    t("chat:toolCallDetails_editsSection"),
    edits.flatMap((edit): NotchIslandWorkDetail[] => [
      ...(edit.path ? [{ format: "files" as const, text: edit.path }] : []),
      ...(edit.oldText
        ? [code(edit.oldText, { header: t("chat:toolCallDetails_before"), tone: "removed" })]
        : []),
      ...(edit.newText
        ? [code(edit.newText, { header: t("chat:toolCallDetails_after"), tone: "added" })]
        : []),
    ]),
  );
}

function diffBlocks(details: WorkLogToolDetails, t: Translate): NotchIslandWorkDetail[] {
  const title = t("workspace:toolCallDetails_diffSection");
  if (details.diff) return [{ format: "diff", title, text: details.diff }];
  return details.diffUnavailable
    ? [{ format: "text", title, text: t("workspace:toolCallDetails_diffUnavailable") }]
    : [];
}

function activityBlock(
  activity: NonNullable<WorkLogEntry["liveActivity"]>,
  t: Translate,
  format: IslandDetailFormat,
): NotchIslandWorkDetail {
  const time = (value: string) =>
    Number.isNaN(Date.parse(value))
      ? value
      : formatTimestamp(value, format.timestampFormat, format.locale);
  return fields(
    [
      [t("chat:detail_status"), formatLiveActivityStateLabel(activity.state)],
      [t("chat:started"), activity.startedAt ? time(activity.startedAt) : null],
      [t("chat:lastActivity"), time(activity.lastActivityAt)],
      [t("chat:elapsed"), formatLiveActivityElapsed(activity, format.nowMs)],
      [
        t("chat:progress"),
        activity.progress === undefined ? null : formatLiveActivityProgress(activity.progress),
      ],
      [t("chat:detail"), activity.detail],
    ],
    t("workspace:profile_activity"),
  );
}

function toolBlocks(
  entry: WorkLogEntry,
  t: Translate,
  format: IslandDetailFormat,
): NotchIslandWorkDetail[] {
  const { liveActivity, nestedToolCalls, toolDetails: details } = entry;
  return [
    ...(liveActivity ? [activityBlock(liveActivity, t, format)] : []),
    ...(nestedToolCalls?.length
      ? [
          {
            format: "fields" as const,
            title: t("chat:toolCallDetails_toolCalls"),
            text: nestedToolCalls.map((call) => `${call.tool}\t${call.status ?? ""}`).join("\n"),
          },
        ]
      : []),
    ...(details?.command
      ? [
          code(
            formatShellTranscript(details.command, details.output),
            outputMeta(details.output, t),
          ),
        ]
      : []),
    ...(details?.files?.length
      ? [
          {
            format: "files" as const,
            title: t("workspace:toolCallDetails_filesSection"),
            text: details.files.join("\n"),
          },
        ]
      : []),
    ...(details ? diffBlocks(details, t) : []),
    ...(details?.edits?.length ? editBlocks(details.edits, t) : []),
    ...(details?.content
      ? [code(details.content, { title: t("chat:toolCallDetails_writtenContent") })]
      : []),
    ...(details?.output && !details.command ? outputBlocks(details.output, t) : []),
  ];
}

function contextBlocks(
  info: NonNullable<WorkLogEntry["providerContextLifecycle"]>,
  t: Translate,
  locale: string,
): NotchIslandWorkDetail[] {
  const provider =
    PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.kind === info.provider)?.displayName ??
    info.provider;
  const yesOrNo = (value: boolean) => (value ? t("chat:common_yes") : t("chat:common_no"));
  return [
    fields([
      [t("workspace:models_customModelProvider"), provider],
      [
        t("chat:previousHistory"),
        info.nativeHistory === "available" ? t("chat:available") : t("chat:lost"),
      ],
      [t("chat:sessionRestarted"), yesOrNo(info.sessionRestarted)],
      [t("chat:why"), providerContextLifecycleReasonLabel(info.restartReason)],
      [
        t("chat:summaryIncluded"),
        info.recapInjected
          ? t("chat:characters", { value0: info.recapCharacters.toLocaleString(locale) })
          : yesOrNo(false),
      ],
    ]),
    ...(info.recapPreview ? [code(info.recapPreview, { title: t("chat:summaryPreview") })] : []),
    ...(info.recapPreview && info.recapPreviewTruncated
      ? [note(t("chat:showingAShortPreviewOfTheSummarySentWith"))]
      : []),
  ];
}

function handoffBlocks(
  info: NonNullable<WorkLogEntry["providerHandoff"]>,
  t: Translate,
  locale: string,
): NotchIslandWorkDetail[] {
  const context = info.contextText
    ? t("chat:characters", { value0: info.contextText.length.toLocaleString(locale) })
    : t("chat:none");
  return [
    fields([
      [t("chat:from"), providerModelLabel(info.sourceModelSelection, info.sourceFastModeNotice, t)],
      [t("chat:to"), providerModelLabel(info.targetModelSelection, info.targetFastModeNotice, t)],
      info.status === "failed"
        ? [t("chat:providerUsage_error"), info.failureDetail ?? t("chat:theSessionDidNotStart")]
        : [t("chat:traitsPicker_context"), context],
    ]),
    ...(info.status === "completed" && info.contextText
      ? [
          code(info.contextText, { title: t("chat:transferredContext") }),
          note(t("chat:sentAheadOfYourNextMessageSoTheNew")),
        ]
      : []),
  ];
}

export function describeIslandWorkDetails(
  entry: WorkLogEntry,
  t: Translate,
  format: IslandDetailFormat,
): NotchIslandWorkDetail[] {
  const blocks = entry.monitorNotification
    ? [
        code(entry.monitorNotification.output, {
          header: formatTimestamp(entry.createdAt, format.timestampFormat, format.locale),
        }),
      ]
    : entry.providerContextLifecycle
      ? contextBlocks(entry.providerContextLifecycle, t, format.locale)
      : entry.providerHandoff
        ? handoffBlocks(entry.providerHandoff, t, format.locale)
        : toolBlocks(entry, t, format);
  const shown = blocks.filter((block) => block.text.trim().length > 0);
  return shown.length > 0 ? shown : [note(t("chat:toolCallDetails_noPayload"))];
}
