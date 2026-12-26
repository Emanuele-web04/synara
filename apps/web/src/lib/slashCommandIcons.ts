import {
  BotIcon,
  BrainIcon,
  BugIcon,
  CanvasIcon,
  ClockIcon,
  ComputerUseIcon,
  EraserIcon,
  FastModeIcon,
  GitForkIcon,
  GoalIcon,
  InfoIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageCircleIcon,
  Minimize2,
  TemporaryThreadIcon,
  WorkflowIcon,
} from "./icons";

export const SLASH_COMMAND_ICONS: Record<string, LucideIcon> = {
  clear: EraserIcon,
  compact: Minimize2,
  model: BrainIcon,
  fast: FastModeIcon,
  plan: ListTodoIcon,
  debug: BugIcon,
  default: MessageCircleIcon,
  review: BugIcon,
  fork: GitForkIcon,
  side: TemporaryThreadIcon,
  status: InfoIcon,
  subagents: BotIcon,
  feedback: BugIcon,
  automation: ClockIcon,
  design: CanvasIcon,
  swarm: WorkflowIcon,
  goal: GoalIcon,
  "computer-use": ComputerUseIcon,
};

export function slashCommandIcon(command: string, fallback: LucideIcon): LucideIcon {
  return SLASH_COMMAND_ICONS[command] ?? fallback;
}
