// Supplemental usage, balances and spending share the same two-column layout.
import type { OpenUsageUsageLine } from "~/lib/openUsageRateLimits";
import { cn } from "~/lib/utils";

export function ProviderUsageLineList({
  className,
  lines,
  surface,
}: {
  className?: string | undefined;
  lines: ReadonlyArray<OpenUsageUsageLine>;
  surface: "settings" | "popover";
}) {
  return (
    <dl
      className={cn(
        "space-y-2 leading-snug wrap-anywhere",
        surface === "popover" ? "text-ui-sm" : "text-ui",
        className,
      )}
    >
      {lines.map((line) => (
        <div
          key={`${line.label}:${line.value}`}
          className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5"
        >
          <dt className="text-muted-foreground">{line.label}</dt>
          <dd className="ms-auto text-right tabular-nums">{line.value}</dd>
          {line.subtitle ? (
            <dd className="w-full text-ui-sm text-muted-foreground">{line.subtitle}</dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
