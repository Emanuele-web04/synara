import type { PullRequestActor } from "@synara/contracts";

import { cn } from "~/lib/utils";
import { PullRequestAvatar } from "./PullRequestAvatar";
import { githubActorName } from "./pullRequestDetail.logic";

export function PullRequestActorLabel({
  actor,
  className,
  avatarClassName,
}: {
  actor: PullRequestActor | null;
  className?: string;
  avatarClassName?: string;
}) {
  const login = actor?.login ?? "ghost";
  const name = githubActorName(actor) ?? login;
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)} title={login}>
      <PullRequestAvatar
        actor={actor}
        size="sm"
        {...(avatarClassName ? { className: avatarClassName } : {})}
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
