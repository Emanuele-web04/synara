import { ClockIcon, GitPullRequestIcon, type LucideIcon } from "~/lib/icons";

export type GroupPanelSectionId = "pull-requests" | "automations";

export interface GroupPanelSectionDescriptor {
  readonly id: GroupPanelSectionId;
  readonly label: string;
  readonly icon: LucideIcon;
}

export const GROUP_PANEL_SECTIONS: readonly GroupPanelSectionDescriptor[] = [
  { id: "pull-requests", label: "Pull requests", icon: GitPullRequestIcon },
  { id: "automations", label: "Automations", icon: ClockIcon },
];
