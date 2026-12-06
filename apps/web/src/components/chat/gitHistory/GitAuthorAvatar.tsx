// FILE: GitAuthorAvatar.tsx
// Purpose: An author's initials on a tinted disc, used by the history rows (in place of the
//          repeated author name) and by the commit detail header.
// Layer: Git history UI

import { cn } from "~/lib/utils";
import { gitGraphLaneColor } from "./gitBranchColors";
import { authorColorIndex, authorInitials } from "./gitCommitRowText";

export function GitAuthorAvatar(props: { name: string; email?: string; className?: string }) {
  // The email is the steadier identity (a name is often spelled two ways across machines),
  // so it picks the colour when the commit carries one.
  const color = gitGraphLaneColor(authorColorIndex(props.email?.trim() || props.name));
  return (
    <span
      aria-hidden="true"
      data-git-author-avatar=""
      className={cn(
        "grid size-4.5 shrink-0 place-items-center rounded-full text-ui-2xs leading-none font-semibold tracking-tight select-none",
        props.className,
      )}
      style={{ color, backgroundColor: `color-mix(in srgb, ${color} 20%, transparent)` }}
    >
      {authorInitials(props.name)}
    </span>
  );
}
