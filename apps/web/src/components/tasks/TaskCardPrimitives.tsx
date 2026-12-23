import type { ComponentProps, ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { TaskMetaTone } from "./tasks.logic";

export const TASK_META_TONE_CLASS: Record<TaskMetaTone, string> = {
  muted: "text-muted-foreground",
  strong: "text-muted-foreground",
  attention: "text-warning",
  review: "text-status-merged",
  failure: "text-status-failure",
};

export function TaskWell({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-2xl bg-[var(--color-background-button-secondary)] px-3.5 py-3",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function TaskPillButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      shape="capsule"
      variant="subtle"
      size="xs"
      {...props}
      className={cn(
        "text-ui-sm text-muted-foreground hover:text-foreground sm:text-ui-sm",
        className,
      )}
    />
  );
}

export function TaskActionButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button shape="capsule" size="xs" {...props} className={cn("px-3", className)} />;
}

export function TaskActionRow({ children }: { children: ReactNode }) {
  return <div className="flex items-center justify-end gap-1.5">{children}</div>;
}

export function TaskCardLabel({ children }: { children: ReactNode }) {
  return <span className="text-ui-sm text-muted-foreground">{children}</span>;
}
