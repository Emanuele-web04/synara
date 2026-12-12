import {
  type ContextWindowSnapshot,
  deriveContextWindowMeterDisplay,
  formatContextWindowSelectionLabel,
  formatContextWindowTokens,
  inferContextWindowSelectionValue,
  formatCostUsd,
} from "~/lib/contextWindow";
import { useState } from "react";
import { useNowMs } from "~/hooks/useNowMs";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ClaudeCacheDetails } from "./ClaudeCacheDetails";
import { Button } from "../ui/button";
import { useTranslation } from "~/i18n";

function formatDurationMs(durationMs: number): string {
  if (durationMs >= 60_000) {
    return `${Math.floor(durationMs / 60_000)}m ${Math.round((durationMs % 60_000) / 1_000)}s`;
  }
  if (durationMs >= 1_000) {
    return `${(durationMs / 1_000).toFixed(durationMs >= 10_000 ? 0 : 1)}s`;
  }
  return `${Math.round(durationMs)}ms`;
}

function tokenBreakdownRows(usage: ContextWindowSnapshot): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const addTokens = (label: string, value: number | null | undefined) => {
    if (value !== null && value !== undefined) {
      rows.push([label, `${formatContextWindowTokens(value)} tokens`]);
    }
  };
  addTokens("Input", usage.inputTokens);
  addTokens("Cached input", usage.cachedInputTokens);
  addTokens("Output", usage.outputTokens);
  addTokens("Reasoning output", usage.reasoningOutputTokens);
  addTokens("Last turn", usage.lastUsedTokens);
  addTokens("Last input", usage.lastInputTokens);
  addTokens("Last cached input", usage.lastCachedInputTokens);
  addTokens("Last output", usage.lastOutputTokens);
  addTokens("Last reasoning output", usage.lastReasoningOutputTokens);
  if (usage.toolUses !== null && usage.toolUses !== undefined) {
    rows.push(["Tool calls", String(usage.toolUses)]);
  }
  if (usage.durationMs !== null && usage.durationMs !== undefined) {
    rows.push(["Duration", formatDurationMs(usage.durationMs)]);
  }
  return rows;
}

export function ContextWindowMeter(props: {
  usage: ContextWindowSnapshot;
  cumulativeCostUsd?: number | null | undefined;
  activeWindowLabel?: string | null | undefined;
  pendingWindowLabel?: string | null | undefined;
  showClaudeCache?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  compactAction?: {
    disabledReason: string | null;
    isSubmitting: boolean;
    onCompact: () => Promise<boolean>;
  };
}) {
  const { t } = useTranslation();

  const { usage, cumulativeCostUsd, activeWindowLabel, pendingWindowLabel } = props;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = props.open ?? internalOpen;
  const nowMs = useNowMs(open && usage.claudeCache != null, 10_000);
  const display = deriveContextWindowMeterDisplay(usage);
  const breakdownRows = tokenBreakdownRows(usage);
  // Auto reads as the window it resolved to ("400k" for a 367k threshold), not "Auto".
  const autoCompactTargetLabel =
    activeWindowLabel === "Auto"
      ? (formatContextWindowSelectionLabel(inferContextWindowSelectionValue(usage.maxTokens)) ??
        activeWindowLabel)
      : activeWindowLabel;
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (display.normalizedPercentage / 100) * circumference;

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setInternalOpen(nextOpen);
        props.onOpenChange?.(nextOpen);
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={150}
        closeDelay={0}
        render={
          <button
            type="button"
            className="group inline-flex shrink-0 items-center justify-center rounded-full p-0.5 transition-opacity hover:opacity-80"
            aria-label={display.ariaLabel}
          >
            <span className="relative flex h-4 w-4 items-center justify-center">
              <svg
                viewBox="0 0 16 16"
                className="-rotate-90 absolute inset-0 h-full w-full transform-gpu"
                aria-hidden="true"
              >
                <circle
                  cx="8"
                  cy="8"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="text-[var(--color-text-foreground-tertiary)] dark:text-[var(--color-text-foreground-tertiary)]"
                />
                <circle
                  cx="8"
                  cy="8"
                  r={radius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="text-primary transition-[stroke-dashoffset] duration-500 ease-out motion-reduce:transition-none dark:text-[var(--color-text-foreground)]"
                />
              </svg>
            </span>
          </button>
        }
      />
      <PopoverPopup tooltipStyle side="top" align="end" className="w-max max-w-none px-3 py-2">
        <div className="space-y-1.5 leading-tight">
          <div className="text-ui-sm font-medium text-muted-foreground">
            {t("chat:sessionStatus_contextWindow")}
          </div>
          {pendingWindowLabel ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:sessionStatus_currentSessionLabel")}{" "}
              {activeWindowLabel ?? t("common:common_unknown")}
            </div>
          ) : null}
          {display.usedPercentageLabel ? (
            <div className="whitespace-nowrap text-ui leading-snug font-medium text-foreground">
              <span>{display.usedPercentageLabel}</span>
              {display.hasReliableTokenRatio ? (
                <>
                  <span className="mx-1">⋅</span>
                  <span>{display.tokenUsageLabel}</span>
                  <span>/</span>
                  <span>
                    {formatContextWindowTokens(usage.maxTokens)} {t("chat:contextUsed")}
                  </span>
                </>
              ) : (
                <span className="ml-1">{t("chat:contextUsed")}</span>
              )}
            </div>
          ) : (
            <div className="text-ui leading-snug text-foreground">
              {display.tokenUsageLabel} {t("chat:tokensUsedSoFar")}
            </div>
          )}
          {/* The usage line already ends in the limit ("30k / 367k"). */}
          {usage.maxTokens !== null && !display.hasReliableTokenRatio ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:activeContextLimit")} {formatContextWindowTokens(usage.maxTokens)}{" "}
              {t("chat:tokens")}
            </div>
          ) : null}
          {props.showClaudeCache && activeWindowLabel ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:autoCompactTarget")} {autoCompactTargetLabel}
            </div>
          ) : null}
          {pendingWindowLabel ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:sessionStatus_nextTurn")} {pendingWindowLabel}
            </div>
          ) : null}
          {(usage.totalProcessedTokens ?? null) !== null &&
          (usage.totalProcessedTokens ?? 0) > usage.usedTokens ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {usage.tokenAccountingVersion === 1
                ? t("chat:estimatedTotalProcessed")
                : t("chat:totalProcessed")}
              : {formatContextWindowTokens(usage.totalProcessedTokens ?? null)} {t("chat:tokens")}
            </div>
          ) : null}
          {usage.compactsAutomatically ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:automaticallyCompactsItsContextWhenNeeded")}
            </div>
          ) : null}
          {cumulativeCostUsd !== null && cumulativeCostUsd !== undefined ? (
            <div className="text-ui leading-snug text-muted-foreground">
              {t("chat:sessionCost")} {formatCostUsd(cumulativeCostUsd)}
            </div>
          ) : null}
          {breakdownRows.length > 0 ? (
            <div className="grid min-w-64 grid-cols-[auto_auto] gap-x-3 gap-y-1 border-t border-border/50 pt-1.5">
              {breakdownRows.map(([label, value]) => (
                <div key={label} className="contents">
                  <span className="text-ui leading-snug text-muted-foreground">{label}</span>
                  <span className="text-right text-ui leading-snug text-foreground">{value}</span>
                </div>
              ))}
            </div>
          ) : null}
          {usage.claudeCache || props.showClaudeCache ? (
            <ClaudeCacheDetails observation={usage.claudeCache ?? undefined} nowMs={nowMs} />
          ) : null}
          {props.compactAction ? (
            <div className="max-w-72 space-y-1.5 border-t border-[color:var(--color-border-light)] pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  props.compactAction.disabledReason !== null || props.compactAction.isSubmitting
                }
                onClick={() => {
                  void props.compactAction?.onCompact();
                }}
              >
                {props.compactAction.isSubmitting
                  ? t("chat:startingCompaction")
                  : t("chat:compactNow")}
              </Button>
              <p className="text-ui leading-relaxed text-muted-foreground">
                {props.compactAction.disabledReason ??
                  t("chat:compactionProcessesThisConversationAndConsumesUsageLaterTurns")}
              </p>
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
