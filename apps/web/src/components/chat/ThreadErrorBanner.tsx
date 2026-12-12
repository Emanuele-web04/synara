// FILE: ThreadErrorBanner.tsx
// Purpose: Presents runtime errors and persistent turn failures with recovery actions.
// Layer: Chat status presentation
// Exports: ThreadErrorBanner
//
// Live session errors sit above the transcript; durable turn failures reuse
// the same banner inside the timeline. Delivery decisions stay in the chat.

import { isProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import { useId, useLayoutEffect, useRef, useState } from "react";

import type { DeliveryNotice } from "../../hooks/useThreadUnblock";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { CopyTextButton } from "../ui/copyTextButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { IconButton } from "../ui/icon-button";
import { CircleAlertIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

type ThreadErrorBannerProps = {
  error: string | null;
  title?: string;
  onContinue?: () => void;
  onChangeModel?: () => void;
  recoveryDisabled?: boolean;
  onDismiss?: () => void;
  deliveryNotice?: DeliveryNotice | undefined;
  onUnblock?: (() => void) | undefined;
  unblocking?: boolean;
  /** Offer "Copy error" (default true). */
  copyable?: boolean;
  className?: string;
};

export function ThreadErrorBanner(props: ThreadErrorBannerProps) {
  if (!props.error) return null;
  // A different failure starts collapsed, with fresh copy feedback.
  return <ThreadErrorBannerContent key={props.error} {...props} error={props.error} />;
}

function ThreadErrorBannerContent({
  error,
  title,
  onContinue,
  onChangeModel,
  recoveryDisabled,
  onDismiss,
  deliveryNotice,
  onUnblock,
  unblocking,
  copyable = true,
  className,
}: ThreadErrorBannerProps & { error: string }) {
  const { t } = useTranslation();

  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  const detailsId = useId();
  const delivery = isProviderDeliveryBlockDetail(error);
  const showDetails = delivery || clamped || expanded;
  // Delivery diagnostics always start hidden. Measure ordinary errors for truncation.
  useLayoutEffect(() => {
    const node = textRef.current;
    if (!node || expanded || delivery) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [delivery, error, expanded]);
  return (
    <Alert
      variant={delivery ? "default" : "error"}
      role={delivery ? "status" : "alert"}
      className={cn(
        "w-full min-w-0 max-w-[36rem] shadow-sm",
        delivery && "max-h-[50dvh] overflow-y-auto [overflow-wrap:anywhere]",
        className,
      )}
    >
      <CircleAlertIcon />
      {delivery ? (
        <AlertTitle>{t("chat:deliveryTitle")}</AlertTitle>
      ) : title ? (
        <AlertTitle>{title}</AlertTitle>
      ) : null}
      <AlertDescription className="min-w-0">
        {delivery ? <p>{deliveryNotice?.message ?? t("chat:deliveryChecking")}</p> : null}
        <p
          ref={textRef}
          id={detailsId}
          className={cn(
            "whitespace-pre-wrap [overflow-wrap:anywhere]",
            expanded ? "max-h-60 overflow-y-auto" : delivery ? "hidden" : "line-clamp-3",
          )}
          tabIndex={expanded ? 0 : undefined}
        >
          {error}
        </p>
        {showDetails || copyable || onContinue ? (
          <div className="flex flex-wrap items-center gap-1">
            {showDetails ? (
              <Button
                size="xs"
                variant="ghost"
                aria-expanded={expanded}
                aria-controls={detailsId}
                onClick={() => setExpanded((value) => !value)}
              >
                <DisclosureChevron open={expanded} />
                {expanded ? t("chat:hideDetails") : t("chat:showDetails")}
              </Button>
            ) : null}
            {copyable ? (
              <CopyTextButton text={error} label={t("common:error")} iconOnly={delivery} />
            ) : null}
            {!delivery && onContinue ? (
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={recoveryDisabled}
                onClick={onContinue}
              >
                {t("chat:continueTask")}
              </Button>
            ) : null}
            {!delivery && onContinue && onChangeModel ? (
              <Button
                size="xs"
                variant="outline"
                disabled={recoveryDisabled}
                onClick={onChangeModel}
              >
                {t("chat:providerModelPicker_changeModel")}
              </Button>
            ) : null}
            {delivery && (onUnblock || unblocking || deliveryNotice?.onCheck) ? (
              <Button
                size="xs"
                variant="outline"
                className="h-auto max-w-full whitespace-normal py-1 sm:h-auto"
                disabled={unblocking}
                onClick={() => (onUnblock ?? deliveryNotice?.onCheck)?.()}
              >
                {unblocking
                  ? t("chat:settingAside")
                  : onUnblock
                    ? t("chat:setAsideRequest")
                    : t("chat:deliveryCheckAgain")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </AlertDescription>
      {onDismiss && !delivery ? (
        <AlertAction className="items-center">
          <IconButton
            label={t("chat:threadError_dismissError")}
            className="size-6 text-destructive/60 hover:text-destructive sm:size-6"
            onClick={onDismiss}
          >
            <XIcon className="size-3.5" />
          </IconButton>
        </AlertAction>
      ) : null}
    </Alert>
  );
}
