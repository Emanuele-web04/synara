import { CANVAS_PAGE_ICONS, type CanvasPageIcon } from "@synara/contracts";
import { renderStaticMarkup } from "~/lib/renderStaticMarkup";
import {
  ArchiveBoxIcon,
  BarChartIcon,
  ComponentsIcon,
  DashboardIcon,
  ImageIcon,
  LineChartIcon,
  PageIcon,
  PencilLineIcon,
  PhoneIcon,
  PieChartIcon,
  PlanIcon,
  SlidesIcon,
  SparklesIcon,
  SwatchIcon,
  TableIcon,
  VectorIcon,
  type LucideIcon,
} from "~/lib/icons";

/**
 * The glyph for each stored page icon key. The keys are what pages keep, so they never change;
 * only the glyph each one draws does.
 */
const GLYPHS: Record<CanvasPageIcon, LucideIcon> = {
  pen: PencilLineIcon,
  bezier: VectorIcon,
  image: ImageIcon,
  table: TableIcon,
  slides: SlidesIcon,
  plan: PlanIcon,
  swatch: SwatchIcon,
  "bar-chart": BarChartIcon,
  "line-chart": LineChartIcon,
  "pie-chart": PieChartIcon,
  phone: PhoneIcon,
  dashboard: DashboardIcon,
  components: ComponentsIcon,
  sparkle: SparklesIcon,
  archive: ArchiveBoxIcon,
};

const LABEL_KEYS: Record<CanvasPageIcon, string> = {
  pen: "workspace:canvasPageIconPen",
  bezier: "workspace:canvasPageIconBezier",
  image: "workspace:canvasPageIconImage",
  table: "workspace:canvasPageIconTable",
  slides: "workspace:canvasPageIconSlides",
  plan: "workspace:canvasPageIconPlan",
  swatch: "workspace:canvasPageIconSwatch",
  "bar-chart": "workspace:canvasPageIconBarChart",
  "line-chart": "workspace:canvasPageIconLineChart",
  "pie-chart": "workspace:canvasPageIconPieChart",
  phone: "workspace:canvasPageIconPhone",
  dashboard: "workspace:canvasPageIconDashboard",
  components: "workspace:canvasPageIconComponents",
  sparkle: "workspace:canvasPageIconSparkle",
  archive: "workspace:canvasPageIconArchive",
};

/**
 * The icons the Page icon menu offers, in order, with their label key and their glyph as SVG
 * markup (native menus cannot draw React components; see nativeMenuIcons).
 */
export const CANVAS_PAGE_ICON_OPTIONS = CANVAS_PAGE_ICONS.map((icon) => {
  const Glyph = GLYPHS[icon];
  let cachedMenuIcon: string | undefined;
  return {
    icon,
    get menuIcon(): string {
      cachedMenuIcon ??= renderStaticMarkup(<Glyph />);
      return cachedMenuIcon;
    },
    labelKey: LABEL_KEYS[icon],
  };
});

/** Whether `icon` is a key this client can draw (a newer client may store one it does not know). */
const isKnownIcon = (icon: string | undefined): icon is CanvasPageIcon =>
  icon !== undefined && icon !== "" && Object.hasOwn(GLYPHS, icon);

export function CanvasPageGlyph({
  icon,
  className,
}: {
  icon: string | undefined;
  className?: string | undefined;
}) {
  // Read straight off the module-level map, so React Compiler sees a static component.
  const Glyph = isKnownIcon(icon) ? GLYPHS[icon] : null;
  return Glyph ? (
    <Glyph className={className} data-canvas-page-icon={icon} />
  ) : (
    <PageIcon className={className} />
  );
}
