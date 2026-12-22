import { SynaraLogo } from "@synara/profile-ui/logo";
import type { ReactNode } from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

export function EmptyChatHero({
  heading,
  headingAriaLabel,
  className,
}: {
  heading: ReactNode;
  /** Names the heading when its content does not (a combobox contributes only its value). */
  headingAriaLabel?: string | undefined;
  className?: string | undefined;
}) {
  const { t } = useTranslation();
  return (
    <div
      // The dithered backdrop keeps a clear zone behind the heading for contrast.
      data-empty-chat-backdrop-quiet=""
      // A size container: the heading scales with the pane it sits in (a narrow Synara Infinity
      // pane in a wide window), not with the window.
      className={cn(
        "@container flex w-full flex-col items-center gap-4 px-6 text-center select-none",
        className,
      )}
    >
      <SynaraLogo aria-label={t("chat:chat_synaraLogo")} className="size-10" />
      <h2
        data-testid="empty-landing-heading"
        aria-label={headingAriaLabel}
        // Balanced lines keep a wrapped heading's last word (and the "?" after the project
        // control, which may break before it) from landing alone on the second line.
        className="text-balance text-[26px] font-normal leading-[1.15] tracking-[-0.015em] text-foreground @[34rem]:text-[30px]"
      >
        {heading}
      </h2>
    </div>
  );
}
