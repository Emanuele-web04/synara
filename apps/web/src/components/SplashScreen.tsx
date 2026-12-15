// FILE: SplashScreen.tsx
// Purpose: Render the branded startup face while the app is still booting a route or session.
// Layer: Shared app loading presentation

import { SynaraLogo } from "@synara/profile-ui/logo";
import { useRef } from "react";
import { RouteInsetSurface } from "~/components/RouteInsetSurface";
import { Spinner } from "~/components/ui/spinner";
import { useTranslation } from "~/i18n";
import { useTimelineSynchronizedAnimations } from "~/lib/animationTimelineSync";
import { useStore } from "~/store";

export function SplashScreen({
  errorMessage,
  onRetry,
}: {
  errorMessage?: string | null;
  onRetry?: (() => void) | null;
}) {
  const { t } = useTranslation();
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const progress = useRef<HTMLSpanElement>(null);
  // Continue the HTML splash's delay across the first React mount.
  useTimelineSynchronizedAnimations(progress);

  const showRetry = Boolean(errorMessage && onRetry);

  return (
    // The shared route surface, so the splash sits in the same block as every other route
    // (under the rail layout's top band) and goes clear with whole-window glass.
    <RouteInsetSurface>
      <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center">
        <div className="relative flex flex-col items-center gap-5 select-none">
          <SynaraLogo aria-label="Synara" className="size-24" />
          {!threadsHydrated && !errorMessage ? (
            <span className="app-boot-splash__progress" ref={progress}>
              <Spinner className="size-5 text-muted-foreground motion-reduce:animate-none" />
            </span>
          ) : null}

          {errorMessage ? (
            <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
              <span className="text-sm text-[var(--color-text-foreground-tertiary)]">
                {errorMessage}
              </span>
              {showRetry ? (
                <button
                  type="button"
                  className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-[var(--sidebar-accent)]"
                  onClick={onRetry ?? undefined}
                >
                  {t("common:common_retry")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </RouteInsetSurface>
  );
}
