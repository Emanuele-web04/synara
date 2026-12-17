import { Fragment, type ReactNode } from "react";
import { createMarkdownCodeFence } from "~/lib/toolCallDetailsFormatting";
import { cn } from "~/lib/utils";
import type { TimestampFormat } from "../../appSettings";
import type { WorkLogToolDetails } from "../../lib/toolCallDetails";
import type { WorkLogLiveActivity, WorkLogNestedToolCall } from "../../workLog";
import { useLiveActivityNow } from "../../lib/liveActivityPresentation";
import ChatMarkdown from "../ChatMarkdown";
import { useTranslation } from "~/i18n";
import {
  liveActivitySection,
  toolDetailSections,
  type WorkDetailOutputMeta,
  type WorkDetailSection,
} from "./workDetailSections";

const DETAIL_HEADER_CLASS_NAME =
  "border-b border-[color:var(--color-border)] px-3 py-2 text-ui-xs font-medium";
const DETAIL_CODE_BLOCK_CLASS_NAME =
  "max-h-[min(46vh,30rem)] overflow-auto whitespace-pre-wrap break-words font-chat-code text-chat-code leading-relaxed text-foreground";
const TOOL_DETAILS_MARKDOWN_CLASS_NAME = "text-ui leading-relaxed";

export function ToolCallDetailsContent({
  details,
  activity,
  nestedToolCalls,
  timestampFormat,
}: {
  details: WorkLogToolDetails | undefined;
  activity?: WorkLogLiveActivity | undefined;
  nestedToolCalls?: ReadonlyArray<WorkLogNestedToolCall> | undefined;
  timestampFormat: TimestampFormat;
}) {
  const { t } = useTranslation();

  if (!details && !activity && (nestedToolCalls?.length ?? 0) === 0) {
    return (
      <div className="rounded-lg border border-[color:var(--color-border)] bg-foreground/2 px-3 py-2 text-ui leading-snug text-muted-foreground">
        {t("chat:toolCallDetails_noPayload")}
      </div>
    );
  }

  return (
    <>
      {activity ? (
        <LiveActivityMetadata activity={activity} timestampFormat={timestampFormat} />
      ) : null}
      {toolDetailSections(details, nestedToolCalls, t).map((section) => (
        <ToolDetailSectionContent
          key={`${section.kind}:${"title" in section ? section.title : ""}`}
          section={section}
        />
      ))}
    </>
  );
}

function ToolDetailSectionContent({ section }: { section: WorkDetailSection }) {
  switch (section.kind) {
    case "calls":
      return (
        <ToolDetailSection title={section.title}>
          <ul className="space-y-1">
            {section.calls.map((call, index) => (
              <li
                key={`${call.tool}:${index}`}
                className="flex min-w-0 items-baseline justify-between gap-2 rounded-md border border-[color:var(--color-border)] bg-foreground/2 px-2 py-1"
              >
                <span className="min-w-0 break-words font-chat-code text-chat-code text-foreground">
                  {call.tool}
                </span>
                {call.status ? (
                  <span className="shrink-0 text-ui-xs text-muted-foreground">{call.status}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </ToolDetailSection>
      );
    case "command":
      return (
        <div className="space-y-2">
          <MarkdownToolCodeBlock language="bash">{section.transcript}</MarkdownToolCodeBlock>
          <ToolOutputMetadata meta={section.meta} />
        </div>
      );
    case "files":
      return (
        <ToolDetailSection title={section.title}>
          <div className="flex flex-wrap gap-1.5">
            {section.files.map((file) => (
              <span
                key={file}
                className="max-w-full rounded-md border border-[color:var(--color-border)] bg-foreground/2 px-2 py-1 font-chat-code text-chat-code text-foreground"
                title={file}
              >
                {file}
              </span>
            ))}
          </div>
        </ToolDetailSection>
      );
    case "diff":
      return (
        <ToolDetailSection title={section.title}>
          <DiffCodeBlock>{section.diff}</DiffCodeBlock>
        </ToolDetailSection>
      );
    case "diff-unavailable":
      return (
        <ToolDetailSection title={section.title}>
          <p className="text-ui-sm text-muted-foreground" data-tool-diff-unavailable="true">
            {section.text}
          </p>
        </ToolDetailSection>
      );
    case "edits":
      return (
        <ToolDetailSection title={section.title}>
          <div className="space-y-3">
            {section.edits.map((edit, index) => (
              <div
                key={`${edit.path ?? "edit"}:${index}`}
                className="overflow-hidden rounded-lg border border-[color:var(--color-border)] bg-foreground/2"
              >
                {edit.path ? (
                  <div className="border-b border-[color:var(--color-border)] px-3 py-2 font-chat-code text-chat-code text-muted-foreground">
                    {edit.path}
                  </div>
                ) : null}
                <div className="grid gap-0 md:grid-cols-2">
                  {edit.before ? (
                    <TextChangeBlock title={edit.before.label} tone="remove">
                      {edit.before.text}
                    </TextChangeBlock>
                  ) : null}
                  {edit.after ? (
                    <TextChangeBlock title={edit.after.label} tone="add">
                      {edit.after.text}
                    </TextChangeBlock>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </ToolDetailSection>
      );
    case "code":
      return (
        <ToolDetailSection title={section.title}>
          <MarkdownToolCodeBlock language="text">{section.text}</MarkdownToolCodeBlock>
        </ToolDetailSection>
      );
    case "output":
      return (
        <ToolDetailSection title={section.title}>
          <div className="space-y-3">
            {section.blocks.map((block) =>
              block.label === null ? (
                <MarkdownToolCodeBlock key="output" language="text">
                  {block.text}
                </MarkdownToolCodeBlock>
              ) : (
                <LabeledCodeBlock key={block.label} title={block.label} tone={block.tone}>
                  {block.text}
                </LabeledCodeBlock>
              ),
            )}
            <ToolOutputMetadata meta={section.meta} />
          </div>
        </ToolDetailSection>
      );
    case "fields":
      return null;
  }
}

function LiveActivityMetadata({
  activity,
  timestampFormat,
}: {
  activity: WorkLogLiveActivity;
  timestampFormat: TimestampFormat;
}) {
  const { t, formatLocale } = useTranslation();
  const nowMs = useLiveActivityNow(activity);
  const section = liveActivitySection(activity, nowMs, t, timestampFormat, formatLocale);

  return (
    <ToolDetailSection title={section.title ?? ""}>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-lg border border-[color:var(--color-border)] bg-foreground/2 px-3 py-2.5 text-ui-sm">
        {section.fields.map((field) => (
          <Fragment key={field.label}>
            <dt className="text-muted-foreground">{field.label}</dt>
            <dd
              className={cn("break-words text-foreground", field.numeric ? "tabular-nums" : null)}
            >
              {field.dateTime ? (
                <time dateTime={field.dateTime} title={field.dateTime}>
                  {field.value}
                </time>
              ) : (
                field.value
              )}
            </dd>
          </Fragment>
        ))}
      </dl>
    </ToolDetailSection>
  );
}

function MarkdownToolCodeBlock(props: { language: string; children: string }) {
  return (
    <ChatMarkdown
      text={createMarkdownCodeFence(props.language, props.children)}
      cwd={undefined}
      className={TOOL_DETAILS_MARKDOWN_CLASS_NAME}
    />
  );
}

function ToolDetailSection(props: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-ui-sm font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

function ToolOutputMetadata({ meta }: { meta: WorkDetailOutputMeta | null }) {
  if (!meta) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-ui-sm text-muted-foreground">
      {meta.exitCode ? (
        <span className="rounded-full border border-[color:var(--color-border)] px-2 py-0.5">
          {meta.exitCode}
        </span>
      ) : null}
      {meta.truncated ? (
        <span className="rounded-full border border-warning/30 bg-warning/8 px-2 py-0.5 text-warning">
          {meta.truncated}
        </span>
      ) : null}
    </div>
  );
}

function LabeledCodeBlock(props: { title: string; tone: "output" | "error"; children: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-[color:var(--color-border)] bg-foreground/2">
      <div
        className={cn(
          DETAIL_HEADER_CLASS_NAME,
          props.tone === "error" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {props.title}
      </div>
      <ToolCodeBlock bare>{props.children}</ToolCodeBlock>
    </div>
  );
}

function TextChangeBlock(props: { title: string; tone: "add" | "remove"; children: string }) {
  return (
    <div
      className={cn(
        "min-w-0 border-[color:var(--color-border)] md:[&:not(:first-child)]:border-l",
        props.tone === "add" ? "bg-success/5" : "bg-destructive/5",
      )}
    >
      <div
        className={cn(
          DETAIL_HEADER_CLASS_NAME,
          props.tone === "add"
            ? "text-[var(--color-decoration-added)]"
            : "text-[var(--color-decoration-deleted)]",
        )}
      >
        {props.title}
      </div>
      <ToolCodeBlock bare>{props.children}</ToolCodeBlock>
    </div>
  );
}

function ToolCodeBlock(props: { children: string; tone?: "default" | "command"; bare?: boolean }) {
  return (
    <pre
      className={cn(
        DETAIL_CODE_BLOCK_CLASS_NAME,
        props.tone === "command" && "text-foreground",
        props.bare
          ? "px-3 py-2.5"
          : "rounded-lg border border-[color:var(--color-border)] bg-foreground/2 px-3 py-2.5",
      )}
    >
      {props.children}
    </pre>
  );
}

function DiffCodeBlock({ children }: { children: string }) {
  const lines = children.split(/\r?\n/);
  return (
    <pre className="max-h-[min(52vh,34rem)] overflow-auto rounded-lg border border-[color:var(--color-border)] bg-foreground/2 px-0 py-2 font-chat-code text-chat-code leading-relaxed">
      {lines.map((line, index) => (
        <span
          key={`${index}:${line.slice(0, 24)}`}
          className={cn(
            "block min-w-max whitespace-pre-wrap break-words px-3",
            line.startsWith("+") && !line.startsWith("+++")
              ? "bg-success/8 text-[var(--color-decoration-added)]"
              : null,
            line.startsWith("-") && !line.startsWith("---")
              ? "bg-destructive/8 text-[var(--color-decoration-deleted)]"
              : null,
            line.startsWith("@@") ? "text-info" : null,
            /^(diff --git|index |--- |\+\+\+ )/.test(line) ? "text-muted-foreground" : null,
          )}
        >
          {line.length > 0 ? line : " "}
        </span>
      ))}
    </pre>
  );
}
