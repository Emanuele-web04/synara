// FILE: InlineVisualBlocks.tsx
// Purpose: A component-spec inline visual drawn with the app's own components: fetches the
//          spec, then renders its blocks (prose, stats, charts, tables, lists, callouts,
//          comparisons, calculators, follow-up choices, tabs) in the reply's flow.
// Layer: Chat transcript row content
// Exports: InlineVisualBlocks, InlineVisualSpecBlocks, InlineVisualBlocksActions

import {
  INLINE_VISUAL_DEFAULT_HEIGHT,
  INLINE_VISUAL_UNFRAMED_BLOCK_TYPES,
  type InlineVisualActivityPayload,
  type InlineVisualBlock,
  type InlineVisualLeafBlock,
  type InlineVisualSpec,
  type ThreadId,
} from "@synara/contracts";
import { INLINE_VISUAL_SERIES_COLORS } from "@synara/shared/inlineVisual";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useTheme } from "~/hooks/useTheme";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  Maximize2,
  MinusIcon,
  TriangleAlertIcon,
  XIcon,
} from "~/lib/icons";
import { inlineVisualQueryOptions } from "~/lib/providerReactQuery";
import { cn } from "~/lib/utils";

import ChatMarkdown from "../ChatMarkdown";
import { SegmentedPicker } from "../SegmentedPicker";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { CopyTextButton } from "../ui/copyTextButton";
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ComposerChoiceRow } from "./ComposerChoiceRow";
import { InlineVisualCalculator } from "./InlineVisualCalculator";
import { InlineVisualBarChart, InlineVisualLineChart } from "./InlineVisualCharts";
import { InlineVisualSurface, toneColor, toneTextClassName } from "./InlineVisualSurface";
import { InlineVisualTable } from "./InlineVisualTable";
import {
  decodeInlineVisualSpec,
  inlineVisualToMarkdown,
  useInlineVisualState,
} from "./inlineVisualBlocks.logic";
import { InlineVisualEmbedContext } from "./inlineVisualEmbedContext";
import { useTranslation } from "~/i18n";

export interface InlineVisualBlocksActions {
  /** Markdown links and file paths resolve against this. */
  readonly cwd: string | undefined;
  /** Sends a follow-up choice as the reader's next message; absent where sending is not possible. */
  readonly onSendChoice?: ((message: string) => void) | undefined;
}

export function InlineVisualBlocks({
  threadId,
  visual,
  actions,
}: {
  readonly threadId: ThreadId;
  readonly visual: InlineVisualActivityPayload;
  readonly actions: InlineVisualBlocksActions;
}) {
  const { t } = useTranslation();

  const source = useQuery(inlineVisualQueryOptions({ threadId, visualId: visual.visualId }));
  const spec = useMemo(
    () => (source.data === undefined ? undefined : decodeInlineVisualSpec(source.data)),
    [source.data],
  );
  const seriesStyle = useSeriesStyle();

  if (spec === undefined) {
    return source.isError ? (
      <BlocksNotice
        title={visual.title}
        message={t("chat:visualUnavailable")}
        {...((source.error as { retryable?: boolean } | null)?.retryable === false
          ? {}
          : { onRetry: () => void source.refetch() })}
      />
    ) : (
      <div
        role="status"
        aria-label={t("chat:loading", { value0: visual.title })}
        className="animate-pulse rounded-2xl bg-[color:color-mix(in_srgb,var(--foreground)_4%,transparent)]"
        style={{ height: visual.height || INLINE_VISUAL_DEFAULT_HEIGHT }}
      />
    );
  }
  if (spec === null) {
    return <BlocksNotice title={visual.title} message={t("chat:thisVisualNeedsANewerSynara")} />;
  }
  return (
    <VisualFigure title={visual.title} style={seriesStyle}>
      {spec.blocks.some((block) => !UNFRAMED_BLOCK_TYPES.has(block.type)) ? (
        <PanelledVisual visual={visual} spec={spec} actions={actions} seriesStyle={seriesStyle} />
      ) : (
        spec.blocks.map((block, index) => (
          <Block
            key={index}
            block={block}
            stateKey={`${visual.visualId}:${index}`}
            actions={actions}
          />
        ))
      )}
    </VisualFigure>
  );
}

/**
 * A spec's blocks outside a chat visual (an Inbox update's): the same panel without its
 * title, source and actions, because the item around it already carries them.
 */
export function InlineVisualSpecBlocks({
  blocks,
  title,
  stateKey,
  actions,
}: {
  readonly blocks: readonly InlineVisualBlock[];
  readonly title: string;
  /** Keeps each block's own state (ticks, inputs, tab) apart from other specs'. */
  readonly stateKey: string;
  readonly actions: InlineVisualBlocksActions;
}) {
  const seriesStyle = useSeriesStyle();
  const framed = blocks.some((block) => !UNFRAMED_BLOCK_TYPES.has(block.type));
  const entries = blocks.map((block, index) => ({ block, stateKey: `${stateKey}:${index}` }));
  const sections = framed ? entries.filter((entry) => entry.block.type !== "choices") : [];
  const loose = framed ? entries.filter((entry) => entry.block.type === "choices") : entries;
  return (
    <VisualFigure title={title} style={seriesStyle}>
      {framed ? (
        <div className="inline-visual-panel flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-xl border border-border">
          {sections.map((entry) => (
            <PanelSection key={entry.stateKey} {...entry} actions={actions} />
          ))}
        </div>
      ) : null}
      {loose.map((entry) => (
        <Block key={entry.stateKey} {...entry} actions={actions} />
      ))}
    </VisualFigure>
  );
}

function useSeriesStyle(): CSSProperties {
  const { resolvedTheme } = useTheme();
  return useMemo(
    () =>
      Object.fromEntries(
        INLINE_VISUAL_SERIES_COLORS[resolvedTheme].map((color, index) => [
          `--series-${index + 2}`,
          color,
        ]),
      ) as CSSProperties,
    [resolvedTheme],
  );
}

const UNFRAMED_BLOCK_TYPES: ReadonlySet<InlineVisualBlock["type"]> = new Set(
  INLINE_VISUAL_UNFRAMED_BLOCK_TYPES,
);

function VisualFigure({
  title,
  style,
  children,
}: {
  readonly title: string;
  readonly style: CSSProperties;
  readonly children: ReactNode;
}) {
  return (
    <figure
      className="inline-visual-blocks @container/visual m-0 flex min-w-0 flex-col gap-4 text-chat"
      style={style}
      aria-label={title}
      data-inline-visual-blocks=""
    >
      {/* A visual never embeds another one; a fence in its prose stays code. */}
      <InlineVisualEmbedContext.Provider value={null}>{children}</InlineVisualEmbedContext.Provider>
    </figure>
  );
}

/**
 * Data blocks in one framed panel under the visual's title, split by hairlines, with
 * the data source and actions at its foot. Follow-up choices are the reader's next
 * step rather than part of the figure, so they follow the panel.
 */
function PanelledVisual({
  visual,
  spec,
  actions,
  seriesStyle,
}: {
  readonly visual: InlineVisualActivityPayload;
  readonly spec: InlineVisualSpec;
  readonly actions: InlineVisualBlocksActions;
  readonly seriesStyle: CSSProperties;
}) {
  const { t } = useTranslation();

  const [expanded, setExpanded] = useState(false);
  const indexed = spec.blocks.map((block, index) => ({ block, index }));
  const sections = indexed.filter((entry) => entry.block.type !== "choices");
  const panel = (inDialog: boolean) => (
    <VisualPanel
      title={visual.title}
      spec={spec}
      inDialog={inDialog}
      onExpand={inDialog ? undefined : () => setExpanded(true)}
    >
      {sections.map(({ block, index }) => (
        <PanelSection
          key={index}
          block={block}
          stateKey={`${visual.visualId}:${index}`}
          actions={actions}
        />
      ))}
    </VisualPanel>
  );
  return (
    <>
      {panel(false)}
      {indexed
        .filter((entry) => entry.block.type === "choices")
        .map(({ block, index }) => (
          <Block
            key={index}
            block={block}
            stateKey={`${visual.visualId}:${index}`}
            actions={actions}
          />
        ))}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogPopup
          className="max-w-[min(64rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0"
          bottomStickOnMobile={false}
          aria-label={t("chat:expandVisual")}
        >
          <DialogPanel className="p-0" scrollFade={false}>
            <VisualFigure title={visual.title} style={seriesStyle}>
              {panel(true)}
            </VisualFigure>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function VisualPanel({
  title,
  spec,
  inDialog,
  onExpand,
  children,
}: {
  readonly title: string;
  readonly spec: InlineVisualSpec;
  readonly inDialog: boolean;
  readonly onExpand: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();

  const before = t("chat:toolCallDetails_before");
  const after = t("chat:toolCallDetails_after");
  const value = t("chat:visualValue");
  const change = t("chat:visualChange");
  const data = useMemo(
    () => inlineVisualToMarkdown(spec, title, { before, after, value, change }),
    [spec, title, before, after, value, change],
  );
  const heading = "m-0 min-w-0 text-chat font-semibold text-pretty";
  return (
    <section
      className={cn(
        "inline-visual-panel min-w-0 overflow-hidden",
        !inDialog && "rounded-xl border border-border",
      )}
    >
      <header className={cn("px-(--visual-inset) pt-3 pb-2.5", inDialog && "pe-12")}>
        {inDialog ? (
          <DialogTitle className={heading}>{title}</DialogTitle>
        ) : (
          <h3 className={heading}>{title}</h3>
        )}
        {spec.subtitle ? (
          <p className="m-0 mt-0.5 text-chat-sm text-pretty text-muted-foreground">
            {spec.subtitle}
          </p>
        ) : null}
      </header>
      <div className="flex flex-col divide-y divide-border border-t border-border">{children}</div>
      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border py-1 ps-(--visual-inset) pe-1.5">
        <span className="min-w-0 flex-1 basis-48 text-chat-sm text-pretty text-muted-foreground">
          {spec.footnote}
        </span>
        <span className="ms-auto flex shrink-0 items-center gap-0.5 text-muted-foreground">
          <CopyTextButton text={data} label={t("chat:visualData")} />
          {onExpand ? (
            <Button size="xs" variant="ghost" onClick={onExpand}>
              <Maximize2 className="size-3" />
              {t("chat:expandVisual")}
            </Button>
          ) : null}
        </span>
      </footer>
    </section>
  );
}

/** A top-level block as a band of the panel: stats run edge to edge, the rest are inset. */
function PanelSection({
  block,
  stateKey,
  actions,
}: {
  readonly block: InlineVisualBlock;
  readonly stateKey: string;
  readonly actions: InlineVisualBlocksActions;
}) {
  if (block.type === "stats") return <StatsBlock block={block} edgeToEdge />;
  return (
    <div className="min-w-0 px-(--visual-inset) py-3.5">
      <Block block={block} stateKey={stateKey} actions={actions} />
    </div>
  );
}

function BlocksNotice(props: {
  readonly title: string;
  readonly message: string;
  readonly onRetry?: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className="flex items-center gap-2 rounded-xl border border-border px-3 py-2 text-muted-foreground text-ui-sm"
      role="status"
    >
      <span className="max-w-[40%] truncate text-foreground">{props.title}</span>
      <span className="min-w-0 flex-1">{props.message}</span>
      {props.onRetry ? (
        <Button size="xs" variant="outline" onClick={props.onRetry}>
          {t("common:common_retry")}
        </Button>
      ) : null}
    </div>
  );
}

function Block({
  block,
  stateKey,
  actions,
}: {
  readonly block: InlineVisualBlock;
  readonly stateKey: string;
  readonly actions: InlineVisualBlocksActions;
}) {
  if (block.type === "tabs")
    return <TabsBlock block={block} stateKey={stateKey} actions={actions} />;
  return <LeafBlock block={block} stateKey={stateKey} actions={actions} />;
}

function LeafBlock({
  block,
  stateKey,
  actions,
}: {
  readonly block: InlineVisualLeafBlock;
  readonly stateKey: string;
  readonly actions: InlineVisualBlocksActions;
}) {
  switch (block.type) {
    case "markdown":
      return (
        <div className="inline-visual-markdown">
          <ChatMarkdown text={block.text} cwd={actions.cwd} isStreaming={false} />
        </div>
      );
    case "stats":
      return <StatsBlock block={block} />;
    case "bar-chart":
      return <InlineVisualBarChart block={block} />;
    case "line-chart":
      return <InlineVisualLineChart block={block} />;
    case "table":
      return <InlineVisualTable block={block} stateKey={stateKey} />;
    case "list":
      return <ListBlock block={block} stateKey={stateKey} />;
    case "callout":
      return <CalloutBlock block={block} />;
    case "compare":
      return <CompareBlock block={block} />;
    case "calculator":
      return <InlineVisualCalculator block={block} stateKey={stateKey} />;
    case "choices":
      return <ChoicesBlock block={block} stateKey={stateKey} onSendChoice={actions.onSendChoice} />;
  }
}

type BlockOf<T extends InlineVisualBlock["type"]> = Extract<InlineVisualBlock, { type: T }>;

type StatItem = BlockOf<"stats">["items"][number];

function StatsBlock({
  block,
  edgeToEdge = false,
}: {
  readonly block: BlockOf<"stats">;
  readonly edgeToEdge?: boolean;
}) {
  const lead = block.items.find((item) => item.lead);
  const rest = block.items.filter((item) => item !== lead);
  // Every cell spans the same rows of the grid, so labels, figures, and details
  // line up across a row even when one of them wraps.
  const rows = rest.some((item) => item.detail || item.trend) ? 3 : 2;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col divide-y divide-border",
        !edgeToEdge && "overflow-hidden rounded-xl border border-border",
      )}
    >
      {lead ? <LeadStat item={lead} /> : null}
      {rest.length > 0 ? (
        <div className="inline-visual-stats" data-count={rest.length}>
          {rest.map((item, index) => (
            <div
              key={`${item.label}:${index}`}
              className="grid min-w-0 grid-rows-subgrid gap-y-0.5 px-(--visual-inset) pt-2.5 pb-3"
              style={{ gridRow: `span ${rows}` }}
            >
              <span className="text-chat-sm text-pretty text-muted-foreground">{item.label}</span>
              <span
                className={cn(
                  "inline-visual-stat-value self-start font-semibold tracking-tight text-balance tabular-nums [overflow-wrap:anywhere]",
                  item.tone === "accent" && toneTextClassName("accent"),
                )}
              >
                {item.value}
              </span>
              {item.detail || item.trend ? <StatDetail item={item} /> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The headline number, set large with its context beside it. */
function LeadStat({ item }: { readonly item: StatItem }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-(--visual-inset) pt-3 pb-3.5">
      <span className="text-chat-sm text-pretty text-muted-foreground">{item.label}</span>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
        <span
          className={cn(
            "inline-visual-lead-value font-semibold text-balance tabular-nums [overflow-wrap:anywhere]",
            item.tone === "accent" && toneTextClassName("accent"),
          )}
        >
          {item.value}
        </span>
        {item.detail || item.trend ? (
          <StatDetail item={item} className="max-w-[42ch] flex-1 basis-48" />
        ) : null}
      </div>
    </div>
  );
}

function StatDetail({ item, className }: { readonly item: StatItem; readonly className?: string }) {
  const { t } = useTranslation();

  return (
    <span
      className={cn(
        "flex min-w-0 items-start gap-1 text-chat-sm text-pretty",
        toneTextClassName(item.tone === "accent" ? undefined : item.tone),
        className,
      )}
    >
      {item.trend === "up" ? (
        <ArrowUpIcon className="mt-[0.2em] size-3.5 shrink-0" aria-label={t("computer:up")} />
      ) : item.trend === "down" ? (
        <ArrowDownIcon className="mt-[0.2em] size-3.5 shrink-0" aria-label={t("computer:down")} />
      ) : item.trend === "flat" ? (
        <MinusIcon className="mt-[0.2em] size-3.5 shrink-0" aria-label={t("chat:flat")} />
      ) : null}
      {item.detail ? <span className="min-w-0">{item.detail}</span> : null}
    </span>
  );
}

function ListBlock({
  block,
  stateKey,
}: {
  readonly block: BlockOf<"list">;
  readonly stateKey: string;
}) {
  const { t } = useTranslation();

  const style = block.style ?? "bullets";
  const [checked, setChecked] = useInlineVisualState<ReadonlyArray<boolean>>(stateKey, () =>
    block.items.map((item) => item.status === "done"),
  );
  const content =
    style === "steps" ? (
      <ol className="m-0 flex list-none flex-col p-0">
        {block.items.map((item, index) => (
          <li key={index} className="relative flex gap-3 pb-3.5 last:pb-0">
            {index < block.items.length - 1 ? (
              <span
                aria-hidden
                className="absolute top-6 bottom-0.5 left-[0.6875rem] w-px bg-[var(--rule)]"
              />
            ) : null}
            <StepMarker status={item.status} />
            <div className="min-w-0 pt-0.5">
              <div className={cn(item.status === "current" && "font-medium")}>{item.title}</div>
              {item.detail ? (
                <div className="text-chat-sm text-muted-foreground">{item.detail}</div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    ) : style === "checklist" ? (
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {block.items.map((item, index) => (
          <li key={index}>
            <label className="flex cursor-pointer items-start gap-2.5">
              <Checkbox
                className="mt-[0.2em]"
                checked={checked[index] ?? false}
                onCheckedChange={(next) =>
                  setChecked((previous) =>
                    block.items.map((_, at) => (at === index ? next : (previous[at] ?? false))),
                  )
                }
              />
              <span className="min-w-0">
                <span
                  className={cn(
                    "transition-colors",
                    checked[index] && "text-muted-foreground line-through",
                  )}
                >
                  {item.title}
                </span>
                {item.detail ? (
                  <span className="block text-chat-sm text-muted-foreground">{item.detail}</span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
    ) : (
      <ListTag numbered={style === "numbered"}>
        {block.items.map((item, index) => (
          <li key={index} className="flex gap-2.5">
            <span
              aria-hidden
              className={cn(
                "shrink-0 tabular-nums",
                style === "numbered"
                  ? "min-w-4 text-muted-foreground"
                  : "mt-[0.6em] size-1.5 rounded-full bg-[var(--chart-muted)]",
              )}
              style={
                style === "numbered" ? undefined : { background: toneColor(item.tone) ?? undefined }
              }
            >
              {style === "numbered" ? t("chat:symbol3", { value0: index + 1 }) : null}
            </span>
            <span className="min-w-0">
              <span
                className={
                  item.tone && item.tone !== "neutral" ? toneTextClassName(item.tone) : undefined
                }
              >
                {item.title}
              </span>
              {item.detail ? (
                <span className="block text-chat-sm text-muted-foreground">{item.detail}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ListTag>
    );
  return block.title !== undefined || style === "steps" || style === "checklist" ? (
    <InlineVisualSurface
      title={block.title}
      aside={
        // The tick count rides on the title row; without a title it would sit alone.
        style === "checklist" && block.title !== undefined ? (
          <span className="text-chat-sm text-muted-foreground tabular-nums">
            {checked.filter(Boolean).length}/{block.items.length}
          </span>
        ) : null
      }
    >
      {content}
    </InlineVisualSurface>
  ) : (
    content
  );
}

function ListTag({
  numbered,
  children,
}: {
  readonly numbered: boolean;
  readonly children: ReactNode;
}) {
  const className = "m-0 flex list-none flex-col gap-1.5 p-0";
  return numbered ? (
    <ol className={className}>{children}</ol>
  ) : (
    <ul className={className}>{children}</ul>
  );
}

function StepMarker({ status }: { readonly status: BlockOf<"list">["items"][number]["status"] }) {
  const { t } = useTranslation();

  const base =
    "relative z-10 flex size-[1.375rem] shrink-0 items-center justify-center rounded-full";
  switch (status) {
    case "done":
      return (
        <span className={cn(base, "bg-[var(--success)] text-[var(--background)]")}>
          <CheckIcon className="size-3" aria-label={t("chat:done")} />
        </span>
      );
    case "failed":
      return (
        <span className={cn(base, "bg-[var(--destructive)] text-[var(--background)]")}>
          <XIcon className="size-3" aria-label={t("common:failed")} />
        </span>
      );
    case "current":
      return (
        <span
          className={cn(base, "border-2 border-[var(--chart-accent)] bg-[var(--background)]")}
          aria-label={t("common:current")}
        >
          <span className="size-2 rounded-full bg-[var(--chart-accent)]" />
        </span>
      );
    default:
      return (
        <span
          className={cn(base, "border border-[var(--chart-muted)] bg-[var(--background)]")}
          aria-label={t("chat:pending")}
        />
      );
  }
}

const CALLOUT_ICONS = {
  info: InfoIcon,
  success: CircleCheckIcon,
  warning: TriangleAlertIcon,
  danger: CircleAlertIcon,
} as const;

function CalloutBlock({ block }: { readonly block: BlockOf<"callout"> }) {
  const tone = block.tone ?? "info";
  const Icon = CALLOUT_ICONS[tone];
  const color = toneColor(tone)!;
  return (
    <aside
      className="flex gap-3 rounded-2xl px-4 py-3"
      style={{ background: `color-mix(in srgb, ${color} 9%, var(--background))` }}
    >
      <Icon className="mt-[0.2em] size-4 shrink-0" style={{ color }} aria-hidden />
      <div className="min-w-0">
        {block.title ? <div className="font-medium">{block.title}</div> : null}
        <div className={cn(block.title && "text-chat-sm text-muted-foreground")}>{block.text}</div>
      </div>
    </aside>
  );
}

function CompareBlock({ block }: { readonly block: BlockOf<"compare"> }) {
  const { t } = useTranslation();

  // Each card spans a row per point (plus its heading), so the same point lines
  // up across cards placed side by side.
  const rows = 1 + Math.max(...block.options.map((option) => option.points.length));
  return (
    <div className="inline-visual-compare" data-count={block.options.length}>
      {block.options.map((option, index) => (
        <InlineVisualSurface
          key={`${option.title}:${index}`}
          card
          highlighted={option.highlight ?? false}
          className={cn(
            "grid grid-rows-subgrid gap-y-2.5",
            option.highlight &&
              "bg-[color:color-mix(in_srgb,var(--chart-accent)_5%,var(--background))]",
          )}
          style={{ gridRow: `span ${rows}` }}
        >
          <div className="min-w-0 pb-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 font-medium text-pretty">{option.title}</span>
              {option.highlight ? (
                <span className="shrink-0 rounded-full bg-[color:color-mix(in_srgb,var(--chart-accent)_14%,transparent)] px-2 py-px text-chat-sm font-medium text-[color:color-mix(in_srgb,var(--chart-accent)_80%,var(--foreground))]">
                  {t("chat:recommended")}
                </span>
              ) : null}
            </div>
            {option.subtitle ? (
              <div className="text-chat-sm text-pretty text-muted-foreground">
                {option.subtitle}
              </div>
            ) : null}
          </div>
          {/* The list's own box steps aside so each point is a row of the card's grid. */}
          <dl className="m-0 contents">
            {option.points.map((point, pointIndex) => (
              <div
                key={`${point.label}:${pointIndex}`}
                className="min-w-0 border-t border-[var(--rule)] pt-2.5"
              >
                <dt className="text-chat-sm text-muted-foreground">{point.label}</dt>
                <dd className="m-0 text-pretty">{point.value}</dd>
              </div>
            ))}
          </dl>
        </InlineVisualSurface>
      ))}
    </div>
  );
}

function ChoicesBlock({
  block,
  stateKey,
  onSendChoice,
}: {
  readonly block: BlockOf<"choices">;
  readonly stateKey: string;
  readonly onSendChoice: ((message: string) => void) | undefined;
}) {
  const [chosen, setChosen] = useInlineVisualState<number | null>(stateKey, null);
  // A selection is consumed synchronously before React commits its disabled state.
  const selectionPending = useRef(false);
  return (
    <div className="flex flex-col gap-1">
      {block.prompt ? (
        <div className="mb-1 text-chat-sm text-muted-foreground">{block.prompt}</div>
      ) : null}
      <div className="-mx-2 flex flex-col">
        {block.options.map((option, index) => (
          <ComposerChoiceRow
            key={`${option.label}:${index}`}
            shortcut={index + 1}
            label={option.label}
            description={option.description ?? null}
            {...(chosen === null ? {} : { selected: chosen === index })}
            disabled={onSendChoice === undefined || (chosen !== null && chosen !== index)}
            onSelect={() => {
              if (onSendChoice === undefined || chosen !== null || selectionPending.current) return;
              selectionPending.current = true;
              setChosen(index);
              onSendChoice(option.message ?? option.label);
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** Labels short and few enough to share a capsule without truncating. */
function compactTabs(tabs: BlockOf<"tabs">["tabs"]): boolean {
  return tabs.length <= 3 && tabs.every((tab) => tab.label.length <= 12);
}

function TabsBlock({
  block,
  stateKey,
  actions,
}: {
  readonly block: BlockOf<"tabs">;
  readonly stateKey: string;
  readonly actions: InlineVisualBlocksActions;
}) {
  const { t } = useTranslation();

  const [active, setActive] = useInlineVisualState(stateKey, "0");
  const tab = block.tabs[Number(active)] ?? block.tabs[0]!;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SegmentedPicker
        value={active}
        options={block.tabs.map((entry, index) => ({ value: String(index), label: entry.label }))}
        onValueChange={setActive}
        ariaLabel={t("chat:views")}
        // The capsule splits its width evenly; more or longer labels wrap as a tab row instead.
        {...(compactTabs(block.tabs) ? { className: "max-w-md" } : { variant: "buttons" as const })}
      />
      <div className="flex min-w-0 flex-col gap-4">
        {tab.blocks.map((child, index) => (
          <LeafBlock
            key={`${active}:${index}`}
            block={child}
            stateKey={`${stateKey}:${active}:${index}`}
            actions={actions}
          />
        ))}
      </div>
    </div>
  );
}
