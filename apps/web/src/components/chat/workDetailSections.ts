import type { ModelSelection } from "@synara/contracts";
import { PROVIDER_DESCRIPTORS } from "@synara/shared/providerMetadata";

import type { TimestampFormat } from "~/appSettings";
import { t } from "~/i18n";
import {
  formatLiveActivityElapsed,
  formatLiveActivityProgress,
  formatLiveActivityStateLabel,
} from "~/lib/liveActivityPresentation";
import type { WorkLogToolDetails, WorkLogToolOutputDetails } from "~/lib/toolCallDetails";
import type { FastModeNotice } from "~/lib/fastModeState";
import { formatThreadModelSummaryLabel, resolveThreadModelSummary } from "~/lib/threadModelSummary";
import { formatShellTranscript } from "~/lib/toolCallDetailsFormatting";
import { formatTimestamp } from "~/timestampFormat";
import type { WorkLogEntry, WorkLogLiveActivity, WorkLogNestedToolCall } from "~/workLog";

type Translate = typeof t;

export interface WorkDetailField {
  readonly label: string;
  readonly value: string;
  readonly dateTime?: string;
  readonly numeric?: true;
}

export interface WorkDetailOutputMeta {
  readonly exitCode: string | null;
  readonly truncated: string | null;
}

export interface WorkDetailEdit {
  readonly path: string | null;
  readonly before: { readonly label: string; readonly text: string } | null;
  readonly after: { readonly label: string; readonly text: string } | null;
}

export interface WorkDetailOutputBlock {
  readonly label: string | null;
  readonly tone: "output" | "error";
  readonly text: string;
}

/** What an opened tool call shows, in order. The app and the notch island each draw these. */
export type WorkDetailSection =
  | {
      readonly kind: "fields";
      readonly title: string | null;
      readonly fields: ReadonlyArray<WorkDetailField>;
    }
  | {
      readonly kind: "calls";
      readonly title: string;
      readonly calls: ReadonlyArray<WorkLogNestedToolCall>;
    }
  | {
      readonly kind: "command";
      readonly transcript: string;
      readonly meta: WorkDetailOutputMeta | null;
    }
  | { readonly kind: "files"; readonly title: string; readonly files: ReadonlyArray<string> }
  | { readonly kind: "diff"; readonly title: string; readonly diff: string }
  | { readonly kind: "diff-unavailable"; readonly title: string; readonly text: string }
  | {
      readonly kind: "edits";
      readonly title: string;
      readonly edits: ReadonlyArray<WorkDetailEdit>;
    }
  | {
      readonly kind: "code";
      readonly title: string;
      readonly text: string;
      readonly hint: string | null;
    }
  | {
      readonly kind: "output";
      readonly title: string;
      readonly blocks: ReadonlyArray<WorkDetailOutputBlock>;
      readonly meta: WorkDetailOutputMeta | null;
    };

function outputMeta(
  output: WorkLogToolOutputDetails | undefined,
  translate: Translate,
): WorkDetailOutputMeta | null {
  if (!output || (output.exitCode === undefined && !output.truncated)) return null;
  return {
    exitCode:
      output.exitCode === undefined ? null : `${translate("chat:exitCode")} ${output.exitCode}`,
    truncated: output.truncated ? translate("chat:toolCallDetails_truncated") : null,
  };
}

function outputSection(output: WorkLogToolOutputDetails, translate: Translate): WorkDetailSection {
  const block = (
    text: string | undefined,
    label: string | null,
    tone: WorkDetailOutputBlock["tone"],
  ): WorkDetailOutputBlock[] => (text ? [{ label, tone, text }] : []);
  return {
    kind: "output",
    title: translate("chat:toolCallDetails_outputSection"),
    blocks: [
      ...block(output.output, null, "output"),
      ...block(output.stdout, translate("chat:toolCallDetails_stdout"), "output"),
      ...block(output.stderr, translate("chat:toolCallDetails_stderr"), "error"),
    ],
    meta: outputMeta(output, translate),
  };
}

function diffSections(details: WorkLogToolDetails, translate: Translate): WorkDetailSection[] {
  const title = translate("workspace:toolCallDetails_diffSection");
  if (details.diff) return [{ kind: "diff", title, diff: details.diff }];
  return details.diffUnavailable
    ? [
        {
          kind: "diff-unavailable",
          title,
          text: translate("workspace:toolCallDetails_diffUnavailable"),
        },
      ]
    : [];
}

function editsSection(
  edits: NonNullable<WorkLogToolDetails["edits"]>,
  translate: Translate,
): WorkDetailSection {
  const side = (label: string, text: string | undefined) =>
    text === undefined ? null : { label, text };
  return {
    kind: "edits",
    title: translate("chat:toolCallDetails_editsSection"),
    edits: edits.map((edit) => ({
      path: edit.path ?? null,
      before: side(translate("chat:toolCallDetails_before"), edit.oldText),
      after: side(translate("chat:toolCallDetails_after"), edit.newText),
    })),
  };
}

export function toolDetailSections(
  details: WorkLogToolDetails | undefined,
  nestedToolCalls: ReadonlyArray<WorkLogNestedToolCall> | undefined,
  translate: Translate,
): WorkDetailSection[] {
  const calls: WorkDetailSection[] = nestedToolCalls?.length
    ? [
        {
          kind: "calls",
          title: translate("chat:toolCallDetails_toolCalls"),
          calls: nestedToolCalls,
        },
      ]
    : [];
  if (!details) return calls;
  return [
    ...calls,
    ...(details.command
      ? [
          {
            kind: "command" as const,
            transcript: formatShellTranscript(details.command, details.output),
            meta: outputMeta(details.output, translate),
          },
        ]
      : []),
    ...(details.files?.length
      ? [
          {
            kind: "files" as const,
            title: translate("workspace:toolCallDetails_filesSection"),
            files: details.files,
          },
        ]
      : []),
    ...diffSections(details, translate),
    ...(details.edits?.length ? [editsSection(details.edits, translate)] : []),
    ...(details.content
      ? [
          {
            kind: "code" as const,
            title: translate("chat:toolCallDetails_writtenContent"),
            text: details.content,
            hint: null,
          },
        ]
      : []),
    ...(details.output && !details.command ? [outputSection(details.output, translate)] : []),
  ];
}

export function liveActivitySection(
  activity: WorkLogLiveActivity,
  nowMs: number,
  translate: Translate,
  timestampFormat: TimestampFormat,
  locale: string,
): Extract<WorkDetailSection, { kind: "fields" }> {
  const time = (label: string, value: string): WorkDetailField => ({
    label,
    dateTime: value,
    value: Number.isNaN(Date.parse(value))
      ? value
      : formatTimestamp(value, timestampFormat, locale),
  });
  const elapsed = formatLiveActivityElapsed(activity, nowMs);
  const progress =
    activity.progress === undefined ? null : formatLiveActivityProgress(activity.progress);
  return {
    kind: "fields",
    title: translate("workspace:profile_activity"),
    fields: [
      {
        label: translate("chat:detail_status"),
        value: formatLiveActivityStateLabel(activity.state),
      },
      ...(activity.startedAt ? [time(translate("chat:started"), activity.startedAt)] : []),
      time(translate("chat:lastActivity"), activity.lastActivityAt),
      ...(elapsed
        ? [{ label: translate("chat:elapsed"), value: elapsed, numeric: true as const }]
        : []),
      ...(progress
        ? [{ label: translate("chat:progress"), value: progress, numeric: true as const }]
        : []),
      ...(activity.detail ? [{ label: translate("chat:detail"), value: activity.detail }] : []),
    ],
  };
}

function providerContextLifecycleReasonLabel(
  reason: NonNullable<WorkLogEntry["providerContextLifecycle"]>["restartReason"],
): string {
  switch (reason) {
    case "conversation-rebuilt":
      return t("chat:conversationRebuiltFromASummary");
    case "fork-from-earlier-turn":
      return t("chat:forkRebuiltUpToTheChosenTurn");
    case "fresh-session":
      return t("chat:newSessionStarted");
    case "interrupt-escalation":
      return t("chat:turnStopEscalatedToASessionRestart");
    case "native-history-unavailable":
      return t("chat:previousHistoryUnavailable");
    case "native-resume-failed":
      return t("chat:couldNotResumeThePreviousSession");
  }
}

export function providerContextSections(
  info: NonNullable<WorkLogEntry["providerContextLifecycle"]>,
  translate: Translate,
  locale: string,
): WorkDetailSection[] {
  const provider =
    PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.kind === info.provider)?.displayName ??
    info.provider;
  const yesOrNo = (value: boolean) =>
    value ? translate("chat:common_yes") : translate("chat:common_no");
  return [
    {
      kind: "fields",
      title: null,
      fields: [
        { label: translate("workspace:models_customModelProvider"), value: provider },
        {
          label: translate("chat:previousHistory"),
          value:
            info.nativeHistory === "available"
              ? translate("chat:available")
              : translate("chat:lost"),
        },
        { label: translate("chat:sessionRestarted"), value: yesOrNo(info.sessionRestarted) },
        {
          label: translate("chat:why"),
          value: providerContextLifecycleReasonLabel(info.restartReason),
        },
        {
          label: translate("chat:summaryIncluded"),
          value: info.recapInjected
            ? translate("chat:characters", {
                value0: info.recapCharacters.toLocaleString(locale),
              })
            : yesOrNo(false),
        },
      ],
    },
    ...(info.recapPreview
      ? [
          {
            kind: "code" as const,
            title: translate("chat:summaryPreview"),
            text: info.recapPreview,
            hint: info.recapPreviewTruncated
              ? translate("chat:showingAShortPreviewOfTheSummarySentWith")
              : null,
          },
        ]
      : []),
  ];
}

function providerModelLabel(
  selection: ModelSelection,
  fastModeNotice: FastModeNotice | null | undefined,
  translate: typeof t,
): string {
  const displayName =
    PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.kind === selection.provider)
      ?.displayName ?? selection.provider;
  const summary = resolveThreadModelSummary(selection, undefined, translate);
  const modelLabel = summary
    ? translate("common:symbol6", {
        value0: formatThreadModelSummaryLabel(summary),
        value1: summary.fastMode
          ? ` · ${fastModeNotice?.label ?? translate("chat:traitsPicker_fast")}`
          : "",
      })
    : selection.model;
  return translate("common:symbol9", {
    value0: displayName,
    value1: modelLabel,
  });
}

export function providerHandoffSections(
  info: NonNullable<WorkLogEntry["providerHandoff"]>,
  translate: Translate,
  locale: string,
): WorkDetailSection[] {
  return [
    {
      kind: "fields",
      title: null,
      fields: [
        {
          label: translate("chat:from"),
          value: providerModelLabel(
            info.sourceModelSelection,
            info.sourceFastModeNotice,
            translate,
          ),
        },
        {
          label: translate("chat:to"),
          value: providerModelLabel(
            info.targetModelSelection,
            info.targetFastModeNotice,
            translate,
          ),
        },
        info.status === "failed"
          ? {
              label: translate("chat:providerUsage_error"),
              value: info.failureDetail ?? translate("chat:theSessionDidNotStart"),
            }
          : {
              label: translate("chat:traitsPicker_context"),
              value: info.contextText
                ? translate("chat:characters", {
                    value0: info.contextText.length.toLocaleString(locale),
                  })
                : translate("chat:none"),
            },
      ],
    },
    ...(info.status === "completed" && info.contextText
      ? [
          {
            kind: "code" as const,
            title: translate("chat:transferredContext"),
            text: info.contextText,
            hint: translate("chat:sentAheadOfYourNextMessageSoTheNew"),
          },
        ]
      : []),
  ];
}
