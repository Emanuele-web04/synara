import { useRef } from "react";

import { useTimelineSynchronizedAnimations } from "~/lib/animationTimelineSync";
import { Loader2Icon, LoaderIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { useTranslation } from "~/i18n";

function Spinner({ className, ...props }: React.ComponentProps<typeof Loader2Icon>) {
  const { t } = useTranslation();

  return (
    <Loader2Icon
      aria-label={t("chat:spinner_loading")}
      className={cn("animate-spin", className)}
      role="status"
      {...props}
    />
  );
}

// Stepped animation instead of animate-spin: a continuous spin repaints every display frame under the composer's backdrop blur.
function LiveStatusSpinner({ className }: { className?: string }) {
  const ref = useRef<SVGSVGElement | null>(null);
  useTimelineSynchronizedAnimations(ref);
  return (
    <LoaderIcon
      ref={ref}
      aria-hidden
      className={cn("animate-spin-stepped motion-reduce:animate-none", className)}
    />
  );
}

export { LiveStatusSpinner, Spinner };
