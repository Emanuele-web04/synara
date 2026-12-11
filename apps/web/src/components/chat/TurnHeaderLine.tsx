// Compact text-only work labels. Disclosure motion belongs to the existing
// Collapsible trigger/panel; the live clock stays isolated in its leaf component.
import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import {
  formatTurnHeaderLabel,
  formatTurnResumedBy,
  type TurnHeader,
  type TurnResumedBy,
} from "./MessagesTimeline.logic";
import { LiveElapsedTimer } from "./LiveElapsedTimer";
import { useTranslation } from "~/i18n";

export function TurnHeaderLine(
  props: {
    fontSize: CSSProperties["fontSize"];
  } & (
    | {
        kind: "settled";
        header: TurnHeader;
        /** The caller closes the label with a hairline, so the label keeps the line's spacing. */
        hairline?: boolean;
        disclosure?: {
          open: boolean;
          renderTrigger: (content: ReactNode) => ReactNode;
        };
      }
    | {
        kind: "live";
        startedAt: string;
        nowLabel?: string | null;
        resumedBy?: ReadonlyArray<TurnResumedBy> | null;
      }
  ),
) {
  const { t } = useTranslation();

  if (props.kind === "live") {
    const resumedBy = props.resumedBy && props.resumedBy.length > 0 ? props.resumedBy : null;
    return (
      <div data-turn-header="live">
        <div
          className={cn("-ml-0.5", resumedBy ? "pb-2" : "pb-4", MUTED_LABEL_TEXT_CLASS_NAME)}
          style={{ fontSize: props.fontSize }}
        >
          {resumedBy
            ? t("chat:resumed", { value0: formatTurnResumedBy(resumedBy, t) })
            : t("chat:workingFor")}
          <span className="tabular-nums">
            {props.nowLabel ?? <LiveElapsedTimer startedAt={props.startedAt} />}
          </span>
        </div>
        {/* Only "Working for" closes with a hairline; a resumed turn's line stands alone. */}
        {/* The row's own padding and the next line's leading bring the space below to match the space above. */}
        {resumedBy ? null : <div aria-hidden className="mb-1.5 h-px w-full bg-border" />}
      </div>
    );
  }

  const { header, disclosure, hairline } = props;
  const content = (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span>{formatTurnHeaderLabel(header, t)}</span>
      {disclosure ? (
        <DisclosureChevron
          open={disclosure.open}
          className="text-[var(--color-text-foreground-tertiary)]"
        />
      ) : null}
    </span>
  );
  return (
    <div
      className={cn("-ml-0.5", hairline ? "pb-4" : "pb-2", MUTED_LABEL_TEXT_CLASS_NAME)}
      style={{ fontSize: props.fontSize }}
      data-turn-header={header.outcome}
    >
      {disclosure ? disclosure.renderTrigger(content) : content}
    </div>
  );
}
