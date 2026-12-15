import type { ReactNode } from "react";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

export function DiffStat({
  insertions,
  deletions,
  separator,
  className,
}: {
  insertions: number;
  deletions: number;
  separator?: ReactNode;
  className?: string;
}) {
  const { formatLocale } = useTranslation();
  return (
    <span
      className={cn("inline-flex items-center gap-1 tabular-nums", className)}
      data-slot="diff-stat"
    >
      <span className="text-success">+{insertions.toLocaleString(formatLocale)}</span>
      {separator}
      <span className="text-destructive">−{deletions.toLocaleString(formatLocale)}</span>
    </span>
  );
}
