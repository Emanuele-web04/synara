import { useTranslation } from "~/i18n";

import type { ReactNode } from "react";

import { XIcon } from "~/lib/icons";
import { IconButton } from "../ui/icon-button";
import { COMPOSER_CAPSULE_ACTION_CLASS_NAME, ComposerCapsule } from "./ComposerCapsule";

interface ComposerTipRowBaseProps {
  icon: ReactNode;
  message: ReactNode;
  onDismiss: () => void;
  dismissLabel?: string;
  testId: string;
}

type ComposerTipRowProps = ComposerTipRowBaseProps &
  (
    | { actionLabel: string; onAction: () => void; actionDisabled?: boolean }
    | { actionLabel?: never; onAction?: never; actionDisabled?: never }
  );

export function ComposerTipRow({
  icon,
  message,
  actionLabel,
  onAction,
  onDismiss,
  dismissLabel,
  actionDisabled,
  testId,
}: ComposerTipRowProps) {
  const { t } = useTranslation();

  return (
    <ComposerCapsule
      icon={icon}
      testId={testId}
      actions={
        <>
          {actionLabel && onAction ? (
            <button
              type="button"
              className={COMPOSER_CAPSULE_ACTION_CLASS_NAME}
              disabled={actionDisabled}
              onClick={onAction}
            >
              {actionLabel}
            </button>
          ) : null}
          <IconButton
            variant="ghost"
            size="icon-chip"
            className="size-5 rounded-full sm:size-5"
            label={dismissLabel ?? t("chat:dismissTip")}
            onClick={onDismiss}
          >
            <XIcon />
          </IconButton>
        </>
      }
    >
      {message}
    </ComposerCapsule>
  );
}
