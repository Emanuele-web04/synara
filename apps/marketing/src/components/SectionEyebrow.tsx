import { cn } from "@/lib/utils";

export function SectionEyebrow({
  children,
  as: Tag = "h2",
  className,
}: {
  children: React.ReactNode;
  as?: "h2" | "h3" | "p";
  className?: string;
}) {
  return (
    <Tag
      className={cn(
        "font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]",
        className,
      )}
    >
      {children}
    </Tag>
  );
}
