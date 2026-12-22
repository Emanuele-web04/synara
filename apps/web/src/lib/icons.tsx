import { type CSSProperties, type FC, type SVGProps } from "react";
import { PiSquareSplitHorizontal, PiSquareSplitVertical } from "react-icons/pi";
import { RiApps2Line } from "react-icons/ri";
import { SiGithub } from "react-icons/si";
import { VscMcp } from "react-icons/vsc";
import { cn } from "./utils";
import { CentralIcon, getCentralIconUrl, type CentralIconVariant } from "./central-icons";
import {
  IconAlertCircle,
  IconAlertOctagon,
  IconAlertTriangle,
  IconArchive,
  IconArrowBackUp,
  IconMoodSmile,
  IconArrowForwardUp,
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconArrowUpRight,
  IconBolt,
  IconBrain,
  IconBulb,
  IconBug,
  IconCamera,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCircleCheck,
  IconCircleDashed,
  IconCoffee,
  IconColumns2,
  IconDots,
  IconDownload,
  IconEye,
  IconFile,
  IconFlag,
  IconFlask2,
  IconHistory,
  IconInfoCircle,
  IconLayoutDistributeHorizontal,
  IconListCheck,
  IconListDetails,
  IconLoader2,
  IconMail,
  IconMaximize,
  IconMinimize,
  IconMinus,
  IconDeviceDesktop,
  IconDeviceLaptop,
  IconDeviceMobileRotated,
  IconPlugOff,
  IconPower,
  IconMessageCircle,
  IconMoon,
  IconPaperclip,
  IconPlus,
  IconRefresh,
  IconRotate2,
  IconSelector,
  IconStar,
  IconStarFilled,
  IconSun,
  IconTextWrap,
  IconTrash,
  IconX,
  type TablerIcon,
} from "@tabler/icons-react";

export type LucideIcon = FC<SVGProps<SVGSVGElement>>;

function adaptIcon(Component: TablerIcon): LucideIcon {
  return function AdaptedIcon(props) {
    return <Component {...(props as any)} />;
  };
}

// Rendering via CSS mask avoids stroke-on-stroke alpha summation, which gave hand-drawn SVGs a stamped-twice look on shared vertices.
function centralIconWrapper(name: string, variant?: CentralIconVariant): LucideIcon {
  return function CentralIconWrapper({ className, style, ...rest }) {
    const ariaLabelRaw = (rest as { ["aria-label"]?: unknown })["aria-label"];
    const label = typeof ariaLabelRaw === "string" ? ariaLabelRaw : undefined;
    return (
      <CentralIcon
        name={name}
        variant={variant}
        className={typeof className === "string" ? className : undefined}
        style={style as CSSProperties | undefined}
        label={label}
      />
    );
  };
}

export const AppsIcon: LucideIcon = (props) => (
  <RiApps2Line className={props.className} style={props.style} />
);
export const BackgroundTrayIcon: LucideIcon = centralIconWrapper("arrow-down-wall");
export const ContextCompactionIcon: LucideIcon = centralIconWrapper("arrows-hide");
export const BackToParentIcon: LucideIcon = centralIconWrapper("arrow-share-left");
export const WorkflowIcon: LucideIcon = centralIconWrapper("agents");
export const ComposerSendArrowIcon: LucideIcon = centralIconWrapper("arrow-up");
export const SkillCubeIcon: LucideIcon = centralIconWrapper("building-blocks");
export const NewThreadIcon: LucideIcon = centralIconWrapper("compose-pencil");
export const ImportThreadIcon: LucideIcon = centralIconWrapper("import");
export const UsageGaugeIcon: LucideIcon = centralIconWrapper("gauge");
export const BugReportIcon: LucideIcon = centralIconWrapper("bug");
export const UserIcon: LucideIcon = centralIconWrapper("user");
export const AddPlusIcon: LucideIcon = centralIconWrapper("plus-medium");
export const DragHandleIcon: LucideIcon = centralIconWrapper("dot-grid-2x3");
export const EraserIcon: LucideIcon = centralIconWrapper("eraser");
export const ArrowLeftIcon = adaptIcon(IconArrowLeft);
export const ArrowRightIcon = adaptIcon(IconArrowRight);
export const ArrowDownIcon = adaptIcon(IconArrowDown);
export const ArrowUpIcon = adaptIcon(IconArrowUp);
export const ArrowUpRightIcon = adaptIcon(IconArrowUpRight);
export const SortIcon: LucideIcon = centralIconWrapper("arrow-top-bottom");
export const AGENT_ROBOT_ICON_NAME = "robot-3";
export const BotIcon: LucideIcon = centralIconWrapper(AGENT_ROBOT_ICON_NAME);
export const BookOpenIcon: LucideIcon = centralIconWrapper("newspaper-2");
export const BugIcon = adaptIcon(IconBug);
export const CameraIcon = adaptIcon(IconCamera);
export const CheckIcon = adaptIcon(IconCheck);
export const ChevronDownIcon = adaptIcon(IconChevronDown);
export const ChevronLeftIcon = adaptIcon(IconChevronLeft);
export const ChevronRightIcon = adaptIcon(IconChevronRight);
export const ChevronUpIcon = adaptIcon(IconChevronUp);
export const ChevronsUpDownIcon = adaptIcon(IconSelector);
export const CircleAlertIcon = adaptIcon(IconAlertCircle);
export const OctagonAlertIcon = adaptIcon(IconAlertOctagon);
export const CircleCheckIcon = adaptIcon(IconCircleCheck);
export const CircleDashedIcon = adaptIcon(IconCircleDashed);
export const CircleQuestionIcon: LucideIcon = centralIconWrapper("circle-questionmark");
export const ArrowUpCircleIcon: LucideIcon = centralIconWrapper("arrow-up-circle");
export const CloudSyncIcon = centralIconWrapper("cloud-sync");
export const Columns2Icon = adaptIcon(IconColumns2);
export const CoffeeIcon = adaptIcon(IconCoffee);
export const ChangesIcon = centralIconWrapper("changes");
export const KEYBINDINGS_ICON_NAME = "shortcut";
export const KeyboardIcon: LucideIcon = centralIconWrapper(KEYBINDINGS_ICON_NAME);
export const COPY_ICON_NAME = "square-behind-square-6";
export { Copy01MirroredIcon as CopyIcon } from "./hugeicons";
export const LightbulbIcon = adaptIcon(IconBulb);
export const LinkIcon = centralIconWrapper("chain-link-3");
export const PageTextIcon: LucideIcon = centralIconWrapper("page-text");
export const GitHubMarkIcon: LucideIcon = centralIconWrapper("github");
export const ChatBubblePlusIcon: LucideIcon = centralIconWrapper("bubble-plus");
export const DiffIcon = centralIconWrapper("difference-modified");
export const DownloadIcon = adaptIcon(IconDownload);
export const BELL_ICON_NAME = "notes";
export const BellIcon: LucideIcon = centralIconWrapper(BELL_ICON_NAME);
export const EllipsisIcon = adaptIcon(IconDots);
export const EyeIcon = adaptIcon(IconEye);
export const LayersIcon: LucideIcon = centralIconWrapper("layers-three");
export const CodeIcon: LucideIcon = centralIconWrapper("code");
export const EYE_OPEN_ICON_NAME = "eye-open";
export const EyeOpenIcon: LucideIcon = centralIconWrapper(EYE_OPEN_ICON_NAME);
export const PaperclipIcon = adaptIcon(IconPaperclip);
export const ArchiveIcon = adaptIcon(IconArchive);
export const BrainIcon = adaptIcon(IconBrain);
export const FileIcon = adaptIcon(IconFile);
export const FlagIcon = adaptIcon(IconFlag);
export const FlaskConicalIcon = adaptIcon(IconFlask2);
export const GitCommitIcon: LucideIcon = centralIconWrapper("commits");
export const GitMergeIcon: LucideIcon = centralIconWrapper("merged");
export const PushIcon: LucideIcon = centralIconWrapper("cloud-simple-upload");
// react-icons marks brand glyphs role="img", an unnamed picture beside a visible label, so the glyph is hidden from accessibility.
export const GitHubIcon: LucideIcon = (props) => (
  <SiGithub className={props.className} style={props.style} aria-hidden />
);
export const IssueOpenedIcon: LucideIcon = centralIconWrapper("record");
export const IssueClosedIcon: LucideIcon = centralIconWrapper("circle-check");
export const IssueNotPlannedIcon: LucideIcon = centralIconWrapper("circle-ban-sign");
export const FilterIcon: LucideIcon = centralIconWrapper("filter-2");
export const TagIcon: LucideIcon = centralIconWrapper("tag");
export const UsersIcon: LucideIcon = centralIconWrapper("user-group");
export const GlobeIcon: LucideIcon = centralIconWrapper("globe");
export const ChartIcon: LucideIcon = centralIconWrapper("chart-1");
export const ShapesIcon: LucideIcon = centralIconWrapper("shapes-plus-x-square-circle");
export const GameIcon: LucideIcon = centralIconWrapper("gamecontroller");
export const WebSearchIcon: LucideIcon = GlobeIcon;
export const ServerIcon: LucideIcon = centralIconWrapper("server");
export const DeviceMobileIcon: LucideIcon = centralIconWrapper("phone");
export const DeviceTabletIcon: LucideIcon = centralIconWrapper("tablet");
export const DeviceComputerIcon: LucideIcon = centralIconWrapper("macbook");
export const DeviceHomeIcon: LucideIcon = centralIconWrapper("home");
export const DeviceShutterIcon: LucideIcon = centralIconWrapper("camera-1");
export const DeviceRecordIcon: LucideIcon = centralIconWrapper("record");
export const DeviceRecordStopIcon: LucideIcon = centralIconWrapper("stop", "fill");
export const DeviceRotateIcon = adaptIcon(IconDeviceMobileRotated);
export const DevicePowerIcon = adaptIcon(IconPower);
export const DeviceDetachIcon = adaptIcon(IconPlugOff);
export const McpIcon: LucideIcon = (props) => (
  <VscMcp className={props.className} style={props.style} />
);
export const PluginIcon: LucideIcon = centralIconWrapper("puzzle");
export const HammerIcon: LucideIcon = centralIconWrapper("hammer");
export const HistoryIcon = adaptIcon(IconHistory);
export const DelegateIcon: LucideIcon = centralIconWrapper("sparkles-two");
export const CalendarIcon: LucideIcon = centralIconWrapper("calendar-1");
export const InfoIcon = adaptIcon(IconInfoCircle);
export const KanbanIcon = centralIconWrapper("columns-3-wide");
export const CursorClickIcon: LucideIcon = centralIconWrapper("cursor-click");
export const ListChecksIcon = adaptIcon(IconListCheck);
export const ListTodoIcon = adaptIcon(IconListDetails);
export const Loader2Icon = adaptIcon(IconLoader2);
export const LoaderCircleIcon = adaptIcon(IconLoader2);
export const LoaderIcon = adaptIcon(IconLoader2);
export const MailIcon = adaptIcon(IconMail);
export const Maximize2 = adaptIcon(IconMaximize);
export const Minimize2 = adaptIcon(IconMinimize);
export const MessageCircleIcon = adaptIcon(IconMessageCircle);
export const MinusIcon = adaptIcon(IconMinus);
export const ChatBubbleIcon: LucideIcon = centralIconWrapper("bubble-text");
export const MicIcon: LucideIcon = centralIconWrapper("microphone");
export const PanelLeftIcon = centralIconWrapper("sidebar-simple-left-wide");
export const PanelRightCloseIcon = centralIconWrapper("sidebar-simple-right-wide");
export const WindowIcon: LucideIcon = centralIconWrapper("window");
export const LayoutSidebarIcon: LucideIcon = centralIconWrapper("layout-sidebar");
export const PENCIL_ICON_NAME = "pencil";
export const PencilIcon: LucideIcon = centralIconWrapper(PENCIL_ICON_NAME);
/** A chat popped out into its own small window (the mini chat). */
export const PICTURE_IN_PICTURE_ICON_NAME = "picture-in-picture";
export const PIN_ICON_NAME = "pin";
export const PinIcon: LucideIcon = centralIconWrapper(PIN_ICON_NAME);
export const PinFilledIcon: LucideIcon = centralIconWrapper("pin", "fill");
export const PauseIcon: LucideIcon = centralIconWrapper("pause", "fill");
export const PlayIcon: LucideIcon = centralIconWrapper("play", "fill");
export const PauseOutlineIcon: LucideIcon = centralIconWrapper("pause");
export const PlayOutlineIcon: LucideIcon = centralIconWrapper("play");
export const TrashCanIcon: LucideIcon = centralIconWrapper("trash-can");
export const GoalIcon: LucideIcon = centralIconWrapper("target-arrow");
export const Plus = adaptIcon(IconPlus);
export const PlusIcon = adaptIcon(IconPlus);
export const RefreshCwIcon = adaptIcon(IconRefresh);
export const RotateCcwIcon = adaptIcon(IconRotate2);
export const Rows3Icon = adaptIcon(IconLayoutDistributeHorizontal);
export const SearchIcon: LucideIcon = centralIconWrapper("magnifying-glass");
export const SettingsIcon: LucideIcon = centralIconWrapper("settings-gear-4");
export const StarIcon = adaptIcon(IconStar);
export const StarFilledIcon = adaptIcon(IconStarFilled);
export const SunIcon = adaptIcon(IconSun);
export const MoonIcon = adaptIcon(IconMoon);
export const DeviceLaptopIcon = adaptIcon(IconDeviceLaptop);
export const MonitorIcon = adaptIcon(IconDeviceDesktop);
export const StopIcon: LucideIcon = centralIconWrapper("stop", "fill");
export const StopFilledIcon: LucideIcon = centralIconWrapper("stop", "fill");
export const SquareSplitHorizontal: LucideIcon = (props) => (
  <PiSquareSplitHorizontal className={props.className} style={props.style} />
);
export const SquareSplitVertical: LucideIcon = (props) => (
  <PiSquareSplitVertical className={props.className} style={props.style} />
);
const TemporaryThreadGlyph = centralIconWrapper("bubble-annotation-5");
export const TemporaryThreadIcon: LucideIcon = ({ className, ...props }) => (
  <TemporaryThreadGlyph className={cn("size-3.5 shrink-0", className)} {...props} />
);
export const TextWrapIcon = adaptIcon(IconTextWrap);
export const Trash2 = adaptIcon(IconTrash);
export const TriangleAlertIcon = adaptIcon(IconAlertTriangle);
export const Undo2Icon = adaptIcon(IconArrowBackUp);
export const ReplyIcon = adaptIcon(IconArrowBackUp);
export const SmileIcon = adaptIcon(IconMoodSmile);
export const ResetIcon: LucideIcon = centralIconWrapper("arrow-rotate-counter-clockwise");
export const Redo2Icon = adaptIcon(IconArrowForwardUp);
export const XIcon = adaptIcon(IconX);
export const ZapIcon = adaptIcon(IconBolt);
export const FastModeIcon: LucideIcon = centralIconWrapper("zap", "fill");
export const FastModeOutlineIcon: LucideIcon = centralIconWrapper("zap");

const fastModeZapMask = `url("${getCentralIconUrl("zap", "fill")}")`;
const ultrafastEchoMask: CSSProperties = {
  maskImage: `${fastModeZapMask}, ${fastModeZapMask}`,
  maskSize: "0.875rem 0.875rem",
  maskPosition: "0.25rem center, 0.1rem center",
  maskRepeat: "no-repeat",
  maskComposite: "subtract",
};

export function UltrafastModeIcon(props: { className?: string | undefined }) {
  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-block h-4 w-[1.125rem] shrink-0", props.className)}
    >
      <span className="absolute inset-0 bg-current" style={ultrafastEchoMask} />
      <FastModeIcon className="absolute top-1/2 left-0 size-3.5 -translate-y-1/2" />
    </span>
  );
}

export {
  AiBrain01Icon as ThinkingIcon,
  HammerIcon as WorkingIcon,
  Loading03Icon as ActivityLoadingIcon,
  MessageSearch01Icon as MessageDeliveryCheckIcon,
  BookOpen01Icon as WorkDetailsIcon,
  AppleReminderIcon as TasksIcon,
  ArrowDataTransferHorizontalIcon as HandoffIcon,
  CheckmarkSquare02Icon as CheckboxCheckedIcon,
  Navigation03Icon as ComputerUseIcon,
  ClockHour7Icon as ClockIcon,
  CollapseIcon as PanelCollapseIcon,
  DashboardCircleIcon as HubIcon,
  Download01Icon as UpdateDownloadIcon,
  ExpandIcon as PanelExpandIcon,
  EraserIcon as ClearReadIcon,
  FilterHorizontalIcon as ActivityFilterIcon,
  TickDouble02Icon as MarkAllReadIcon,
  Folder02Icon as FolderOpenIcon,
  FolderAddIcon,
  FolderClosedIcon as FolderIcon,
  BookOpen01Icon as BookIcon,
  File01Icon as FileReadIcon,
  Layers01Icon as ToolGroupMixedIcon,
  ToolsIcon as ToolCallIcon,
  GiftIcon,
  MessageEdit01Icon as FeedbackIcon,
  SlidersHorizontalIcon as CustomizeIcon,
  FolderLibraryIcon as FoldersIcon,
  GitMergeConflictIcon,
  GitPullRequestArrowIcon as GitPullRequestIcon,
  GitPullRequestClosedIcon,
  GitPullRequestCreateArrowIcon as CreatePullRequestIcon,
  GitPullRequestDraftIcon,
  WorkflowCircle05Icon as GitBranchIcon,
  WorkflowCircle05Icon as GitForkIcon,
  SidechatIcon,
  SourceCodeSquareIcon as EditorViewIcon,
  GitCompareArrowsIcon as CodeReviewIcon,
  Home07Icon as HomeIcon,
  InboxIcon,
  Infinity01Icon as InfinityIcon,
  Camera01Icon,
  CornerDownRightIcon as SteerIcon,
  CornerDownRightIcon as ChildThreadsIcon,
  Key01Icon,
  MoreHorizontalIcon,
  LinkSquare02Icon as ExternalLinkIcon,
  LayoutAlignLeftIcon,
  LayoutAlignRightIcon,
  LayoutLeftIcon,
  LayoutRightIcon,
  PanelTopOpenIcon,
  PlusSignIcon,
  SquareIcon as CheckboxUncheckedIcon,
  SplitIcon as WorktreeIcon,
  SquareTerminalIcon as TerminalIcon,
  WorkflowCircle06Icon as GitMergedSimpleIcon,
} from "./hugeicons";

export {
  PaintBoardIcon as CanvasIcon,
  Cursor01Icon as CursorIcon,
  HandIcon,
  FrameIcon as FrameToolIcon,
  RectangularIcon as RectangleIcon,
  TextIcon as TextToolIcon,
  Image01Icon as ImageIcon,
  Comment01Icon as CommentIcon,
  Undo03Icon as UndoIcon,
  Redo03Icon as RedoIcon,
  PenTool03Icon as VectorIcon,
  ViewIcon as VisibleIcon,
  ViewOffSlashIcon as HiddenIcon,
  SquareLock02Icon as LockIcon,
  SquareUnlock02Icon as UnlockIcon,
  ArrowShrinkIcon as ResizeToFitIcon,
  ArrowExpandIcon as ResizeToFillIcon,
  AlignLeftIcon,
  AlignHorizontalCenterIcon,
  AlignRightIcon,
  AlignTopIcon,
  AlignVerticalCenterIcon,
  AlignBottomIcon,
  Rotate01Icon as RotationIcon,
  Rotate360Icon as Rotate90Icon,
  ArrowRight02Icon as FlexRowIcon,
  ArrowDown02Icon as FlexColumnIcon,
  ArrowDown02Icon as UnderlineOffsetIcon,
  CornerDownLeftIcon as FlexWrapIcon,
  SeparatorVerticalIcon as GapHorizontalIcon,
  SeparatorHorizontalIcon as GapVerticalIcon,
  ArrowHorizontalIcon as PaddingHorizontalIcon,
  ArrowHorizontalIcon as ScrubCursorIcon,
  ArrowVerticalIcon as PaddingVerticalIcon,
  ArrowLeftToLineIcon as PaddingLeftIcon,
  ArrowUpToLineIcon as PaddingTopIcon,
  ArrowRightToLineIcon as PaddingRightIcon,
  ArrowDownToLineIcon as PaddingBottomIcon,
  ArrowAllDirectionIcon as AllSidesIcon,
  SquareRoundCornerIcon as CornerRadiusIcon,
  BorderNone02Icon as IndividualCornersIcon,
  SolidLine01Icon as StrokeWidthIcon,
  TextFontIcon as FontSizeIcon,
  ParagraphSpacingIcon as LineHeightIcon,
  LetterSpacingIcon,
  TextAlignLeftIcon,
  TextAlignCenterIcon,
  TextAlignRightIcon,
  TextAlignJustifyCenterIcon as TextAlignJustifyIcon,
  AlignBoxTopCenterIcon as TextAlignTopIcon,
  AlignBoxMiddleCenterIcon as TextAlignMiddleIcon,
  AlignBoxBottomCenterIcon as TextAlignBottomIcon,
  ParagraphIcon as TextFormattingIcon,
  BlurIcon,
  ColorPickerIcon as EyedropperIcon,
  Cancel01Icon,
  Copy01Icon,
  Tick02Icon,
  CheckmarkCircle02Icon as ResolveIcon,
  UndoIcon as RestoreIcon,
  MinusSignIcon,
  DragDropVerticalIcon,
  StarIcon as FavoriteIcon,
  ArrowUp02Icon as SendIcon,
  ArrowLeft02Icon as BackIcon,
  FilterIcon as FunnelIcon,
  UserIcon as PersonIcon,
  BotIcon as AgentBotIcon,
  GridViewIcon,
  LeftToRightListBulletIcon as ListViewIcon,
  PencilLineIcon,
  TableIcon,
  Presentation01Icon as SlidesIcon,
  Route01Icon as PlanIcon,
  ColorsIcon as SwatchIcon,
  ChartColumnIcon as BarChartIcon,
  ChartLineData01Icon as LineChartIcon,
  PieChartIcon,
  SmartPhone01Icon as PhoneIcon,
  DashboardSquare01Icon as DashboardIcon,
  ComponentIcon as ComponentsIcon,
  SparklesIcon,
  Archive02Icon as ArchiveBoxIcon,
  File02Icon as PageIcon,
  File02Icon as AttachedFileIcon,
  Delete02Icon as DeleteIcon,
  PencilEdit02Icon as RenameIcon,
  ArrowExpand01Icon as OpenFullSizeIcon,
  ArrowShrink02Icon as CollapseToPaneIcon,
} from "./hugeicons";
