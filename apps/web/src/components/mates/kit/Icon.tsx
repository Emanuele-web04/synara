import { LiveStatusSpinner } from "~/components/ui/spinner";
import {
  ArrowDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  SearchIcon,
  SettingsIcon,
  SortIcon,
  StarIcon,
  StopIcon,
  XIcon,
  type LucideIcon,
} from "~/lib/icons";
import { cn } from "~/lib/utils";

const ICONS = {
  "arrow-down": ArrowDownIcon,
  "arrow-right": ChevronRightIcon,
  check: CheckIcon,
  "chevron-down": ChevronDownIcon,
  close: XIcon,
  file: FileIcon,
  search: SearchIcon,
  settings: SettingsIcon,
  sort: SortIcon,
  star: StarIcon,
  stop: StopIcon,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS | "loading";

export type IconSize = "md" | "sm" | "xs";

const SIZE_CLASS: Record<IconSize, string> = { md: "size-4", sm: "size-3.5", xs: "size-2.75" };

export function Icon({ name, size = "md" }: { readonly name: IconName; readonly size?: IconSize }) {
  if (name === "loading") return <LiveStatusSpinner className={cn("shrink-0", SIZE_CLASS[size])} />;
  const Glyph = ICONS[name];
  return <Glyph aria-hidden className={cn("shrink-0", SIZE_CLASS[size])} />;
}
