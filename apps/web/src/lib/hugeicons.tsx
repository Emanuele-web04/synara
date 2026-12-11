// FILE: hugeicons.tsx
// Purpose: The Hugeicons the app uses (stroke · rounded), inlined as SVG so the icon
//          package is not a dependency. Paths copied verbatim from
//          @hugeicons/core-free-icons 4.3.5 (MIT, https://hugeicons.com). To add one, print
//          its entry with `node apps/web/scripts/hugeicon-snippet.mjs <icon-name>`.
// Layer: Icon registry (re-exported from ~/lib/icons)

import type { SVGProps } from "react";

import type { LucideIcon } from "./icons";

interface HugeiconPath {
  d: string;
  // Hugeicons leaves the cap off lines that meet the frame, so they stop flush with it.
  round?: boolean;
  // Some paths round only the cap or only the join (the folders); `round` sets both.
  roundCap?: boolean;
  roundJoin?: boolean;
}

// Hugeicons draws a 1.5 stroke on a 24 grid, under 1px once shrunk to the 12–14px of
// meta rows and menus; callers rendering one that small pass a heavier `strokeWidth`.
// `mirror` flips the drawing left to right, then `rotate` turns it clockwise by that many degrees;
// both pivot on the center of the grid.
function createHugeicon(
  displayName: string,
  paths: readonly HugeiconPath[],
  options: { strokeWidth?: number; rotate?: number; mirror?: boolean } = {},
): LucideIcon {
  const drawnPaths = paths.map((path) => (
    <path
      key={path.d}
      d={path.d}
      {...(path.round || path.roundCap ? { strokeLinecap: "round" } : {})}
      {...(path.round || path.roundJoin ? { strokeLinejoin: "round" } : {})}
    />
  ));
  const transform =
    [
      options.rotate ? `rotate(${options.rotate} 12 12)` : null,
      options.mirror ? "translate(24 0) scale(-1 1)" : null,
    ]
      .filter(Boolean)
      .join(" ") || null;
  function Hugeicon(props: SVGProps<SVGSVGElement>) {
    const labelled = Boolean(props["aria-label"] || props["aria-labelledby"]);
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={24}
        height={24}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={options.strokeWidth ?? 1.5}
        role={labelled ? "img" : undefined}
        aria-hidden={labelled ? undefined : true}
        data-slot="hugeicon"
        {...props}
      >
        {transform ? <g transform={transform}>{drawnPaths}</g> : drawnPaths}
      </svg>
    );
  }
  Hugeicon.displayName = displayName;
  return Hugeicon;
}

const ROUNDED_SQUARE =
  "M11 3H13C16.7712 3 18.6569 3 19.8284 4.17157C21 5.34315 21 7.22876 21 11V13C21 16.7712 21 18.6569 19.8284 19.8284C18.6569 21 16.7712 21 13 21H11C7.22876 21 5.34315 21 4.17157 19.8284C3 18.6569 3 16.7712 3 13V11C3 7.22876 3 5.34315 4.17157 4.17157C5.34315 3 7.22876 3 11 3Z";

/** Sidebar on the right, collapsed to a slim handle (`layout-align-right`). */
export const LayoutAlignRightIcon = createHugeicon("LayoutAlignRightIcon", [
  { d: ROUNDED_SQUARE, round: true },
  { d: "M16 8L16 16", round: true },
]);

/** Sidebar on the left, open (`layout-left`). */
export const LayoutLeftIcon = createHugeicon("LayoutLeftIcon", [
  {
    d: "M20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12C2.5 7.52166 2.5 5.28248 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088Z",
    round: true,
  },
  { d: "M9 21.5L9 2.5" },
]);

/** Sidebar on the left, collapsed to a slim handle (`layout-align-left`). */
export const LayoutAlignLeftIcon = createHugeicon("LayoutAlignLeftIcon", [
  { d: ROUNDED_SQUARE, round: true },
  { d: "M8.00488 16.0049L8.00488 8.00488", round: true },
]);

/** Sidebar on the right, open (`layout-right`). */
export const LayoutRightIcon = createHugeicon("LayoutRightIcon", [
  {
    d: "M3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124Z",
    round: true,
  },
  { d: "M15 2.5L15 21.5" },
]);

/** Bottom drawer, collapsed to a slim bottom bar (matching `LayoutAlignRightIcon`). */
export const LayoutAlignBottomIcon = createHugeicon(
  "LayoutAlignBottomIcon",
  [
    { d: ROUNDED_SQUARE, round: true },
    { d: "M16 8L16 16", round: true },
  ],
  { rotate: 90 },
);

/** Bottom drawer, open (matching `LayoutRightIcon`). */
export const LayoutBottomIcon = createHugeicon(
  "LayoutBottomIcon",
  [
    {
      d: "M3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124Z",
      round: true,
    },
    { d: "M15 2.5L15 21.5" },
  ],
  { rotate: 90 },
);

/** Top panel with an open chevron (`panel-top-open`): the Environment panel toggle. */
export const PanelTopOpenIcon = createHugeicon("PanelTopOpenIcon", [
  {
    d: "M2.49219 12C2.49219 7.52166 2.49219 5.28249 3.88343 3.89124C5.27467 2.5 7.51384 2.5 11.9922 2.5C16.4705 2.5 18.7097 2.5 20.1009 3.89124C21.4922 5.28249 21.4922 7.52166 21.4922 12C21.4922 16.4783 21.4922 18.7175 20.1009 20.1088C18.7097 21.5 16.4705 21.5 11.9922 21.5C7.51384 21.5 5.27467 21.5 3.88343 20.1088C2.49219 18.7175 2.49219 16.4783 2.49219 12Z",
  },
  { d: "M20.9922 9L2.99219 9", round: true },
  { d: "M8.99219 13L11.9922 16L14.9922 13", round: true },
]);

/** Plus (`plus-sign`): add actions in the top bar, matching the toggles beside them. */
export const PlusSignIcon = createHugeicon("PlusSignIcon", [
  { d: "M12 4V20M20 12H4", round: true },
]);

/** Expand (`expand`): grow a panel or card to its larger size. */
export const ExpandIcon = createHugeicon("ExpandIcon", [
  {
    d: "M19 12L19 8.99996C19 7.11435 18.9999 6.17155 18.4142 5.58577C17.8284 4.99999 16.8856 4.99999 15 5L12 5.00001",
    round: true,
  },
  {
    d: "M5 12L5.00003 15C5.00004 16.8856 5.00005 17.8284 5.58584 18.4142C6.17163 19 7.11443 19 9.00004 19L12 19",
    round: true,
  },
]);

/** Collapse (`collapse`): return an expanded panel or card to its compact size. */
export const CollapseIcon = createHugeicon("CollapseIcon", [
  {
    d: "M13 4L13 7.00002C13 8.88563 13.0001 9.82843 13.5858 10.4142C14.1716 11 15.1144 11 17 11L20 11",
    round: true,
  },
  {
    d: "M11.0001 20L11 17C11 15.1144 11 14.1715 10.4142 13.5858C9.82843 13 8.88563 13 7.00002 13L4.00006 13",
    round: true,
  },
]);

/**
 * Merged pull request (`workflow-circle-06`): the PR-state glyph for "merged". Always a
 * small status glyph beside the heavier Central PR glyphs, so it defaults to their weight.
 */
export const WorkflowCircle06Icon = createHugeicon(
  "WorkflowCircle06Icon",
  [
    {
      d: "M9 5C9 6.65685 7.65685 8 6 8C4.34315 8 3 6.65685 3 5C3 3.34315 4.34315 2 6 2C7.65685 2 9 3.34315 9 5Z",
    },
    {
      d: "M21 14C21 15.6569 19.6569 17 18 17C16.3431 17 15 15.6569 15 14C15 12.3431 16.3431 11 18 11C19.6569 11 21 12.3431 21 14Z",
    },
    {
      d: "M9 19C9 20.6569 7.65685 22 6 22C4.34315 22 3 20.6569 3 19C3 17.3431 4.34315 16 6 16C7.65685 16 9 17.3431 9 19Z",
    },
    { d: "M6 8V16", round: true },
    { d: "M15 14H12C8.68629 14 6 11.3137 6 8", round: true },
  ],
  { strokeWidth: 1.75 },
);

/** Download (`download-01`): the rail's update button. */
export const Download01Icon = createHugeicon("Download01Icon", [
  {
    d: "M2.99969 17.0002C2.99969 17.9302 2.99969 18.3952 3.10192 18.7767C3.37932 19.8119 4.18796 20.6206 5.22324 20.898C5.60474 21.0002 6.06972 21.0002 6.99969 21.0002L16.9997 21.0002C17.9297 21.0002 18.3947 21.0002 18.7762 20.898C19.8114 20.6206 20.6201 19.8119 20.8975 18.7767C20.9997 18.3952 20.9997 17.9302 20.9997 17.0002",
    round: true,
  },
  {
    d: "M16.4998 11.5002C16.4998 11.5002 13.1856 16.0002 11.9997 16.0002C10.8139 16.0002 7.49976 11.5002 7.49976 11.5002M11.9997 15.0002V3.00016",
    round: true,
  },
]);

/** Hand off (`arrow-data-transfer-horizontal`): move a thread to another provider or worktree. */
export const ArrowDataTransferHorizontalIcon = createHugeicon("ArrowDataTransferHorizontalIcon", [
  {
    d: "M19 9H6.65856C5.65277 9 5.14987 9 5.02472 8.69134C4.89957 8.38268 5.25517 8.01942 5.96637 7.29289L8.21091 5",
    round: true,
  },
  {
    d: "M5 15H17.3414C18.3472 15 18.8501 15 18.9753 15.3087C19.1004 15.6173 18.7448 15.9806 18.0336 16.7071L15.7891 19",
    round: true,
  },
]);

const CHECKBOX_SQUARE =
  "M2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12Z";

/** Unchecked box of an inline toggle such as the composer's Worktree option (`square`). */
export const SquareIcon = createHugeicon("SquareIcon", [{ d: CHECKBOX_SQUARE }]);

/** Checked twin of SquareIcon (`checkmark-square-02`). */
export const CheckmarkSquare02Icon = createHugeicon("CheckmarkSquare02Icon", [
  { d: CHECKBOX_SQUARE },
  { d: "M8 12.5L10.5 15L16 9", round: true },
]);

/** Hub (`dashboard-circle`, four circles together): related work gathered in one place. */
export const DashboardCircleIcon = createHugeicon("DashboardCircleIcon", [
  {
    d: "M21 6.75C21 4.67893 19.3211 3 17.25 3C15.1789 3 13.5 4.67893 13.5 6.75C13.5 8.82107 15.1789 10.5 17.25 10.5C19.3211 10.5 21 8.82107 21 6.75Z",
  },
  {
    d: "M10.5 6.75C10.5 4.67893 8.82107 3 6.75 3C4.67893 3 3 4.67893 3 6.75C3 8.82107 4.67893 10.5 6.75 10.5C8.82107 10.5 10.5 8.82107 10.5 6.75Z",
  },
  {
    d: "M21 17.25C21 15.1789 19.3211 13.5 17.25 13.5C15.1789 13.5 13.5 15.1789 13.5 17.25C13.5 19.3211 15.1789 21 17.25 21C19.3211 21 21 19.3211 21 17.25Z",
  },
  {
    d: "M10.5 17.25C10.5 15.1789 8.82107 13.5 6.75 13.5C4.67893 13.5 3 15.1789 3 17.25C3 19.3211 4.67893 21 6.75 21C8.82107 21 10.5 19.3211 10.5 17.25Z",
  },
]);

/** The one closed folder: projects, paths, and file-tree rows (`folder-closed`). */
export const FolderClosedIcon = createHugeicon("FolderClosedIcon", [
  {
    d: "M2 13C2.06427 12.3499 2.20951 11.9124 2.53777 11.5858C3.12654 11 4.07416 11 5.9694 11H18.0306C19.9258 11 20.8735 11 21.4622 11.5858C21.7905 11.9124 21.9357 12.3499 22 13",
    round: true,
  },
  {
    d: "M8 7H16.75C18.8567 7 19.91 7 20.6667 7.50559C20.9943 7.72447 21.2755 8.00572 21.4944 8.33329C22 9.08996 22 10.1433 22 12.25C22 15.7612 22 17.5167 21.1573 18.7779C20.7926 19.3238 20.3238 19.7926 19.7779 20.1573C18.5167 21 16.7612 21 13.25 21H12C7.28595 21 4.92893 21 3.46447 19.5355C2 18.0711 2 15.714 2 11V7.94427C2 6.1278 2 5.21956 2.38032 4.53806C2.65142 4.05227 3.05227 3.65142 3.53806 3.38032C4.21956 3 5.1278 3 6.94427 3C8.10802 3 8.6899 3 9.19926 3.19101C10.3622 3.62712 10.8418 4.68358 11.3666 5.73313L12 7",
    roundCap: true,
  },
]);

/** The one open folder: an expanded project or directory, and "open in folder" actions (`folder-02`). */
export const Folder02Icon = createHugeicon("Folder02Icon", [
  {
    d: "M2 19V7.54902C2 6.10516 2 5.38322 2.24332 4.81647C2.5467 4.10985 3.10985 3.5467 3.81647 3.24332C4.38322 3 5.09805 3 6.54902 3H7.04311C7.64819 3 8.22075 3.27394 8.60041 3.74509L10.4175 6M10.4175 6H16C17.4001 6 18.1002 6 18.635 6.27248C19.1054 6.51217 19.4878 6.89462 19.7275 7.36502C20 7.8998 20 8.59987 20 10V11M10.4175 6H7",
    round: true,
  },
  {
    d: "M3.15802 15.5144L3.45643 14.7717C4.19029 12.9449 4.55723 12.0316 5.3224 11.5158C6.08757 11 7.07557 11 9.05157 11H17.1119C19.8004 11 21.1446 11 21.7422 11.8787C22.3397 12.7575 21.8405 14.0002 20.842 16.4856L20.5436 17.2283C19.8097 19.0551 19.4428 19.9684 18.6776 20.4842C17.9124 21 16.9244 21 14.9484 21H6.88812C4.19961 21 2.85535 21 2.25782 20.1213C1.66029 19.2425 2.15953 17.9998 3.15802 15.5144Z",
    roundJoin: true,
  },
]);

/** Stacked folders: the explorer / file tree and the Spaces rail item (`folder-library`). */
export const FolderLibraryIcon = createHugeicon("FolderLibraryIcon", [
  {
    d: "M16.2627 10.5H7.73725C5.15571 10.5 3.86494 10.5 3.27143 11.3526C2.67793 12.2052 3.11904 13.4258 4.00126 15.867L5.08545 18.867C5.54545 20.1398 5.77545 20.7763 6.2889 21.1381C6.80235 21.5 7.47538 21.5 8.82143 21.5H15.1786C16.5246 21.5 17.1976 21.5 17.7111 21.1381C18.2245 20.7763 18.4545 20.1398 18.9146 18.867L19.9987 15.867C20.881 13.4258 21.3221 12.2052 20.7286 11.3526C20.1351 10.5 18.8443 10.5 16.2627 10.5Z",
  },
  {
    d: "M19 8C19 7.53406 19 7.30109 18.9239 7.11732C18.8224 6.87229 18.6277 6.67761 18.3827 6.57612C18.1989 6.5 17.9659 6.5 17.5 6.5H6.5C6.03406 6.5 5.80109 6.5 5.61732 6.57612C5.37229 6.67761 5.17761 6.87229 5.07612 7.11732C5 7.30109 5 7.53406 5 8",
    round: true,
  },
  {
    d: "M16.5 4C16.5 3.53406 16.5 3.30109 16.4239 3.11732C16.3224 2.87229 16.1277 2.67761 15.8827 2.57612C15.6989 2.5 15.4659 2.5 15 2.5H9C8.53406 2.5 8.30109 2.5 8.11732 2.57612C7.87229 2.67761 7.67761 2.87229 7.57612 3.11732C7.5 3.30109 7.5 3.53406 7.5 4",
    round: true,
  },
]);

/** Add a folder or project: ⌘K "Add project" and the folder pickers (`folder-add`). */
export const FolderAddIcon = createHugeicon("FolderAddIcon", [
  {
    d: "M13 21H12C7.28595 21 4.92893 21 3.46447 19.5355C2 18.0711 2 15.714 2 11V7.94427C2 6.1278 2 5.21956 2.38032 4.53806C2.65142 4.05227 3.05227 3.65142 3.53806 3.38032C4.21956 3 5.1278 3 6.94427 3C8.10802 3 8.6899 3 9.19926 3.19101C10.3622 3.62712 10.8418 4.68358 11.3666 5.73313L12 7M8 7H16.75C18.8567 7 19.91 7 20.6667 7.50559C20.9943 7.72447 21.2755 8.00572 21.4944 8.33329C21.9796 9.05942 21.9992 10.0588 22 12",
    roundCap: true,
  },
  { d: "M18 13V21M22 17H14", round: true },
]);

/** Inbox: the sidebar nav entry and the rail's Inbox item (`inbox`). */
export const InboxIcon = createHugeicon("InboxIcon", [
  {
    d: "M2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12Z",
    round: true,
  },
  {
    d: "M21.5 13.5H16.5743C15.7322 13.5 15.0706 14.2036 14.6995 14.9472C14.2963 15.7551 13.4889 16.5 12 16.5C10.5111 16.5 9.70373 15.7551 9.30054 14.9472C8.92942 14.2036 8.26777 13.5 7.42566 13.5H2.5",
    roundJoin: true,
  },
]);

/** Home: the rail's Home item (`home-07`). */
export const Home07Icon = createHugeicon("Home07Icon", [
  {
    d: "M12.8924 2.80982L21.4876 9.59547C21.8112 9.85095 22 10.2405 22 10.6528C22 11.3969 21.3969 12 20.6528 12H20V15.5C20 18.3284 20 19.7426 19.1213 20.6213C18.2426 21.5 16.8284 21.5 14 21.5H10C7.17157 21.5 5.75736 21.5 4.87868 20.6213C4 19.7426 4 18.3284 4 15.5V12H3.34716C2.60315 12 2 11.3969 2 10.6528C2 10.2405 2.1888 9.85095 2.5124 9.59547L11.1076 2.80982C11.3617 2.60915 11.6761 2.5 12 2.5C12.3239 2.5 12.6383 2.60915 12.8924 2.80982Z",
    round: true,
  },
  {
    d: "M14.5 21.5V17C14.5 16.0654 14.5 15.5981 14.299 15.25C14.1674 15.022 13.978 14.8326 13.75 14.701C13.4019 14.5 12.9346 14.5 12 14.5C11.0654 14.5 10.5981 14.5 10.25 14.701C10.022 14.8326 9.83261 15.022 9.70096 15.25C9.5 15.5981 9.5 16.0654 9.5 17V21.5",
    round: true,
  },
]);

/** Code review: the sidebar entry, the project row's shortcut, and the rail item (`git-compare-arrows`). */
export const GitCompareArrowsIcon = createHugeicon("GitCompareArrowsIcon", [
  {
    d: "M5 9.00098C6.65685 9.00098 8 7.65783 8 6.00098C8 4.34412 6.65685 3.00098 5 3.00098C3.34315 3.00098 2 4.34412 2 6.00098C2 7.65783 3.34315 9.00098 5 9.00098Z",
    round: true,
  },
  {
    d: "M12 6.00146H14C15.8692 6.00146 16.8038 6.00146 17.5 6.40339C17.9561 6.66669 18.3348 7.04541 18.5981 7.50146C19 8.19762 19 9.13223 19 11.0015",
    round: true,
  },
  {
    d: "M19 21.001C20.6569 21.001 22 19.6578 22 18.001C22 16.3441 20.6569 15.001 19 15.001C17.3431 15.001 16 16.3441 16 18.001C16 19.6578 17.3431 21.001 19 21.001Z",
    round: true,
  },
  {
    d: "M12 18.002H10C8.13077 18.002 7.19615 18.002 6.5 17.6C6.04394 17.3367 5.66523 16.958 5.40192 16.502C5 15.8058 5 14.8712 5 13.002",
    round: true,
  },
  {
    d: "M9.00002 15.001C9.00002 15.001 12 17.2104 12 18.001C12 18.7916 9 21.001 9 21.001",
    round: true,
  },
  {
    d: "M15 9.00195C15 9.00195 12 6.79249 12 6.00193C12 5.21137 15 3.00195 15 3.00195",
    round: true,
  },
]);

/** Schedule: Automations everywhere they appear, plus snooze and scheduled sends (`clock-hour-7`). */
export const ClockHour7Icon = createHugeicon("ClockHour7Icon", [
  { d: "M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12Z", round: true },
  { d: "M12 6V12L10 15.5", round: true },
]);

/** Tasks: the sidebar nav entry and the rail's Tasks item (`apple-reminder`). */
export const AppleReminderIcon = createHugeicon("AppleReminderIcon", [
  {
    d: "M3 12C3 7.75736 3 5.63604 4.31802 4.31802C5.63604 3 7.75736 3 12 3C16.2426 3 18.364 3 19.682 4.31802C21 5.63604 21 7.75736 21 12C21 16.2426 21 18.364 19.682 19.682C18.364 21 16.2426 21 12 21C7.75736 21 5.63604 21 4.31802 19.682C3 18.364 3 16.2426 3 12Z",
    round: true,
  },
  {
    d: "M7.37545 7.99976H7.25045M7.37482 11.9999H7.24982M7.37498 15.9999H7.24998M7.50045 7.99976C7.50045 8.13783 7.38852 8.24976 7.25045 8.24976C7.11238 8.24976 7.00045 8.13783 7.00045 7.99976C7.00045 7.86169 7.11238 7.74976 7.25045 7.74976C7.38852 7.74976 7.50045 7.86169 7.50045 7.99976ZM7.49982 11.9999C7.49982 12.138 7.38789 12.2499 7.24982 12.2499C7.11175 12.2499 6.99982 12.138 6.99982 11.9999C6.99982 11.8618 7.11175 11.7499 7.24982 11.7499C7.38789 11.7499 7.49982 11.8618 7.49982 11.9999ZM7.49998 15.9999C7.49998 16.138 7.38805 16.2499 7.24998 16.2499C7.11191 16.2499 6.99998 16.138 6.99998 15.9999C6.99998 15.8618 7.11191 15.7499 7.24998 15.7499C7.38805 15.7499 7.49998 15.8618 7.49998 15.9999Z",
    round: true,
  },
  { d: "M11 8H17M11 12H17M11 16H17", round: true },
]);

/** Worktree: where a thread runs in its own checkout, turned 90° right to read as a split to the right (`split`). */
export const SplitIcon = createHugeicon(
  "SplitIcon",
  [
    {
      d: "M21 8.5V6.6C21 4.90294 21 4.05442 20.4728 3.52721C19.9456 3 19.0971 3 17.4 3H15.5M20 4L14.5 9.5",
      round: true,
    },
    {
      d: "M3 8.5V6.6C3 4.90294 3 4.05442 3.52721 3.52721C4.05442 3 4.90294 3 6.6 3H8.5M4 4L9.65686 9.65686C10.813 10.813 11.391 11.391 11.6955 12.1261C12 12.8612 12 13.6787 12 15.3137V21",
      round: true,
    },
  ],
  { rotate: 90 },
);

/** Editor view: the in-app editor workspace row in the Environment panel (`source-code-square`). */
export const SourceCodeSquareIcon = createHugeicon("SourceCodeSquareIcon", [
  {
    d: "M16 10L17.2265 11.0572C17.7422 11.5016 18 11.7239 18 12C18 12.2761 17.7422 12.4984 17.2265 12.9428L16 14",
    round: true,
  },
  {
    d: "M8 10L6.77346 11.0572C6.25782 11.5016 6 11.7239 6 12C6 12.2761 6.25782 12.4984 6.77346 12.9428L8 14",
    round: true,
  },
  { d: "M13 9L11 15", round: true },
  {
    d: "M2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12Z",
  },
]);

/** Computer use: the pointer an agent drives, mirrored so it leans left like a cursor (`navigation-03`). */
export const Navigation03Icon = createHugeicon(
  "Navigation03Icon",
  [
    {
      d: "M11.922 4.79004C16.6963 3.16245 19.0834 2.34866 20.3674 3.63261C21.6513 4.91656 20.8375 7.30371 19.21 12.078L18.1016 15.3292C16.8517 18.9958 16.2267 20.8291 15.1964 20.9808C14.9195 21.0216 14.6328 20.9971 14.3587 20.9091C13.3395 20.5819 12.8007 18.6489 11.7231 14.783C11.4841 13.9255 11.3646 13.4967 11.0924 13.1692C11.0134 13.0742 10.9258 12.9866 10.8308 12.9076C10.5033 12.6354 10.0745 12.5159 9.21705 12.2769C5.35111 11.1993 3.41814 10.6605 3.0909 9.64127C3.00292 9.36724 2.97837 9.08053 3.01916 8.80355C3.17088 7.77332 5.00419 7.14834 8.6708 5.89838L11.922 4.79004Z",
    },
  ],
  { mirror: true },
);

/** Terminal: panes, tabs, thread rows, command output, and the "Open in terminal" action (`square-terminal`). */
export const SquareTerminalIcon = createHugeicon("SquareTerminalIcon", [
  {
    d: "M7.49219 7.5L8.71873 8.55719C9.23437 9.00163 9.49219 9.22386 9.49219 9.5C9.49219 9.77614 9.23437 9.99836 8.71873 10.4428L7.49219 11.5",
    round: true,
  },
  { d: "M11.4922 12.5H15.4922", round: true },
  {
    d: "M11.9922 21C15.7419 21 17.6168 21 18.9311 20.0451C19.3556 19.7367 19.7289 19.3634 20.0373 18.9389C20.9922 17.6246 20.9922 15.7497 20.9922 12C20.9922 8.25027 20.9922 6.3754 20.0373 5.06107C19.7289 4.6366 19.3556 4.26331 18.9311 3.95491C17.6168 3 15.7419 3 11.9922 3C8.24246 3 6.36759 3 5.05326 3.95491C4.62879 4.26331 4.2555 4.6366 3.9471 5.06107C2.99219 6.3754 2.99219 8.25027 2.99219 12C2.99219 15.7497 2.99219 17.6246 3.9471 18.9389C4.2555 19.3634 4.62879 19.7367 5.05326 20.0451C6.36759 21 8.24246 21 11.9922 21Z",
    round: true,
  },
]);

/** Open outside the app: external links, Finder reveal, GitHub, and "Open PR in browser" (`link-square-02`). */
export const LinkSquare02Icon = createHugeicon("LinkSquare02Icon", [
  {
    d: "M11.0991 3.00012C7.45013 3.00669 5.53932 3.09629 4.31817 4.31764C3.00034 5.63568 3.00034 7.75704 3.00034 11.9997C3.00034 16.2424 3.00034 18.3638 4.31817 19.6818C5.63599 20.9999 7.75701 20.9999 11.9991 20.9999C16.241 20.9999 18.3621 20.9999 19.6799 19.6818C20.901 18.4605 20.9906 16.5493 20.9972 12.8998",
    round: true,
  },
  {
    d: "M20.556 3.49612L11.0487 13.0586M20.556 3.49612C20.062 3.00151 16.7343 3.04761 16.0308 3.05762M20.556 3.49612C21.05 3.99074 21.0039 7.32273 20.9939 8.02714",
    round: true,
  },
]);

/** Side chats: the dock pane, its launcher, and the ⌘K "new chat" action (a chat bubble with a plus). */
export const SidechatIcon = createHugeicon("SidechatIcon", [
  {
    d: "M12 20.75C17.1086 20.75 21.25 16.8325 21.25 12C21.25 7.16751 17.1086 3.25 12 3.25C6.89137 3.25 2.75 7.16751 2.75 12C2.75 13.67 3.2446 15.2308 4.10279 16.5583C4.42077 17.0502 4.58903 17.6394 4.44147 18.2062C4.26303 18.8917 4.03461 19.5654 3.77778 20.2353C4.78011 20.1734 5.73649 20.0366 6.66503 19.8213C7.17064 19.7041 7.70044 19.7652 8.17727 19.9702C9.34243 20.471 10.6368 20.75 12 20.75Z",
    roundJoin: true,
  },
  { d: "M12 8.75V15.25M8.75 12H15.25", roundCap: true },
]);

/** Full changelog and the gift picker option (`gift`). */
export const GiftIcon = createHugeicon("GiftIcon", [
  {
    d: "M4 11V15C4 18.2998 4 19.9497 5.02513 20.9749C6.05025 22 7.70017 22 11 22H13C16.2998 22 17.9497 22 18.9749 20.9749C20 19.9497 20 18.2998 20 15V11",
    round: true,
  },
  {
    d: "M3 9C3 8.25231 3 7.87846 3.20096 7.6C3.33261 7.41758 3.52197 7.26609 3.75 7.16077C4.09808 7 4.56538 7 5.5 7H18.5C19.4346 7 19.9019 7 20.25 7.16077C20.478 7.26609 20.6674 7.41758 20.799 7.6C21 7.87846 21 8.25231 21 9C21 9.74769 21 10.1215 20.799 10.4C20.6674 10.5824 20.478 10.7339 20.25 10.8392C19.9019 11 19.4346 11 18.5 11H5.5C4.56538 11 4.09808 11 3.75 10.8392C3.52197 10.7339 3.33261 10.5824 3.20096 10.4C3 10.1215 3 9.74769 3 9Z",
    roundJoin: true,
  },
  {
    d: "M6 3.78571C6 2.79949 6.79949 2 7.78571 2H8.14286C10.2731 2 12 3.7269 12 5.85714V7H9.21429C7.43908 7 6 5.56091 6 3.78571Z",
    roundJoin: true,
  },
  {
    d: "M18 3.78571C18 2.79949 17.2005 2 16.2143 2H15.8571C13.7269 2 12 3.7269 12 5.85714V7H14.7857C16.5609 7 18 5.56091 18 3.78571Z",
    roundJoin: true,
  },
  { d: "M12 11L12 22", round: true },
]);

/** Send feedback: the Help menu row (`message-edit-01`). */
export const MessageEdit01Icon = createHugeicon("MessageEdit01Icon", [
  {
    d: "M21.9165 10.5001C21.9351 10.6557 21.9495 10.8127 21.9598 10.9708C22.0134 11.801 22.0134 12.6608 21.9598 13.491C21.6856 17.7333 18.3536 21.1126 14.1706 21.3906C12.7435 21.4855 11.2536 21.4853 9.8294 21.3906C9.33896 21.358 8.8044 21.241 8.34401 21.0514C7.83177 20.8404 7.5756 20.7349 7.44544 20.7509C7.31527 20.7669 7.1264 20.9062 6.74868 21.1847C6.08268 21.6758 5.24367 22.0286 3.99943 21.9983C3.37026 21.983 3.05568 21.9753 2.91484 21.7352C2.77401 21.4951 2.94941 21.1627 3.30021 20.4979C3.78674 19.5759 4.09501 18.5204 3.62791 17.6747C2.82343 16.4667 2.1401 15.0361 2.04024 13.491C1.98659 12.6608 1.98659 11.801 2.04024 10.9708C2.31441 6.7285 5.64639 3.34925 9.8294 3.07119C11.0318 2.99126 12.2812 2.97868 13.5 3.0338",
    round: true,
  },
  { d: "M8.5 15.0001H15.5M8.5 10.0001H11", round: true },
  {
    d: "M20.8684 2.43946L21.5607 3.13183C22.1465 3.71761 22.1465 4.66736 21.5607 5.25315L17.9333 8.94881C17.648 9.23416 17.283 9.42652 16.8863 9.50061L14.6381 9.98865C14.2832 10.0657 13.9671 9.75054 14.0431 9.39537L14.5217 7.16005C14.5958 6.76336 14.7881 6.39836 15.0735 6.11301L18.747 2.43946C19.3328 1.85368 20.2826 1.85368 20.8684 2.43946Z",
    round: true,
  },
]);

/** Docs: the Help menu row and the book picker option (`book-open-01`). */
export const BookOpen01Icon = createHugeicon("BookOpen01Icon", [
  {
    d: "M7.99978 3.5H6.60021C4.43183 3.5 3.34764 3.5 2.67399 4.17362C2.00034 4.84724 2.00029 5.93144 2.00021 8.09982L2 13.3998C1.99992 15.5684 1.99987 16.6526 2.67353 17.3263C3.34719 18 4.43146 18 6.6 18H8.95042C10.4329 18 11.7092 19.0464 11.9999 20.5V5.5C11.0556 4.24097 9.99989 3.5 7.99978 3.5Z",
    round: true,
  },
  {
    d: "M16.0001 3.5H17.3997C19.5681 3.5 20.6523 3.5 21.3259 4.17362C21.9996 4.84724 21.9996 5.93144 21.9997 8.09982L21.9999 13.3998C22 15.5684 22 16.6526 21.3264 17.3263C20.6527 18 19.5684 18 17.3999 18H15.0495C13.567 18 12.2907 19.0464 12 20.5V5.5C12.9443 4.24097 14 3.5 16.0001 3.5Z",
    round: true,
  },
]);

/** Customize this surface: Customize sidebar (`sliders-horizontal`). */
export const SlidersHorizontalIcon = createHugeicon("SlidersHorizontalIcon", [
  { d: "M3.99963 5.00055L9.99963 5.00031", roundCap: true },
  { d: "M12.9996 5.00031L19.9996 5.00031", roundCap: true },
  { d: "M15.9996 9.00031L15.9996 15.0003", roundCap: true },
  { d: "M9.99963 2.00031L9.99963 8.00031", roundCap: true },
  { d: "M11.9996 16.0003L11.9996 22.0003", roundCap: true },
  { d: "M15.9996 12.0001L19.9996 12.0003", roundCap: true },
  { d: "M3.99963 12.0005L12.9996 12.0003", roundCap: true },
  { d: "M11.9996 19.0003L19.9996 19.0003", roundCap: true },
  { d: "M3.99963 19.0005L8.99963 19.0003", roundCap: true },
]);

/** Merge conflicts: the PR conflict state, the PR context card, and the Environment panel row (`git-merge-conflict`). */
export const GitMergeConflictIcon = createHugeicon("GitMergeConflictIcon", [
  {
    d: "M12 6H13C14.8692 6 15.8038 6 16.5 6.40192C16.9561 6.66523 17.3348 7.04394 17.5981 7.5C18 8.19615 18 9.13077 18 11",
    round: true,
  },
  { d: "M6 12V21", round: true },
  { d: "M9 3L3 9", round: true },
  { d: "M9 9L3 3", round: true },
  {
    d: "M18 21C19.6569 21 21 19.6569 21 18C21 16.3431 19.6569 15 18 15C16.3431 15 15 16.3431 15 18C15 19.6569 16.3431 21 18 21Z",
    round: true,
  },
]);

/** Pull request: the classic open-PR glyph, the PR state set, and the "View PR" action (`git-pull-request-arrow`). */
export const GitPullRequestArrowIcon = createHugeicon("GitPullRequestArrowIcon", [
  {
    d: "M5 9C6.65685 9 8 7.65685 8 6C8 4.34315 6.65685 3 5 3C3.34315 3 2 4.34315 2 6C2 7.65685 3.34315 9 5 9Z",
    round: true,
  },
  { d: "M5 13V21", round: true },
  {
    d: "M19 21C20.6569 21 22 19.6569 22 18C22 16.3431 20.6569 15 19 15C17.3431 15 16 16.3431 16 18C16 19.6569 17.3431 21 19 21Z",
    round: true,
  },
  {
    d: "M12 6H14C15.8692 6 16.8038 6 17.5 6.40192C17.9561 6.66523 18.3348 7.04394 18.5981 7.5C19 8.19615 19 9.13077 19 11M15 3C15 3 12 5.20944 12 6C12 6.79056 15 9 15 9",
    round: true,
  },
]);

/** Create a pull request: the Create PR buttons and menu rows (`git-pull-request-create-arrow`). */
export const GitPullRequestCreateArrowIcon = createHugeicon("GitPullRequestCreateArrowIcon", [
  {
    d: "M5 9C6.65685 9 8 7.65685 8 6C8 4.34315 6.65685 3 5 3C3.34315 3 2 4.34315 2 6C2 7.65685 3.34315 9 5 9Z",
    round: true,
  },
  { d: "M5 13V21", round: true },
  {
    d: "M12 6H14C15.8692 6 16.8038 6 17.5 6.40192C17.9561 6.66523 18.3348 7.04394 18.5981 7.5C19 8.19615 19 9.13077 19 11M15 3C15 3 12 5.20944 12 6C12 6.79056 15 9 15 9",
    round: true,
  },
  { d: "M19 15V21M22 18H16", round: true },
]);

/** Branch: the branch pickers, thread rows, and every branch/fork marker (`workflow-circle-05`). */
export const WorkflowCircle05Icon = createHugeicon("WorkflowCircle05Icon", [
  {
    d: "M9 5C9 6.65685 7.65685 8 6 8C4.34315 8 3 6.65685 3 5C3 3.34315 4.34315 2 6 2C7.65685 2 9 3.34315 9 5Z",
  },
  {
    d: "M21 5C21 6.65685 19.6569 8 18 8C16.3431 8 15 6.65685 15 5C15 3.34315 16.3431 2 18 2C19.6569 2 21 3.34315 21 5Z",
  },
  {
    d: "M9 19C9 20.6569 7.65685 22 6 22C4.34315 22 3 20.6569 3 19C3 17.3431 4.34315 16 6 16C7.65685 16 9 17.3431 9 19Z",
  },
  { d: "M6 8V16", round: true },
  {
    d: "M6 12H14C15.4001 12 16.1002 12 16.635 11.7275C17.1054 11.4878 17.4878 11.1054 17.7275 10.635C18 10.1002 18 9.40013 18 8",
    round: true,
  },
]);

/** Draft pull request, from the same family as the open glyph (`git-pull-request-draft`). */
export const GitPullRequestDraftIcon = createHugeicon("GitPullRequestDraftIcon", [
  { d: "M6 8L6 16", round: true },
  { d: "M4 18A2 2 0 1 0 8 18A2 2 0 1 0 4 18Z" },
  { d: "M4 6A2 2 0 1 0 8 6A2 2 0 1 0 4 6Z" },
  { d: "M16 18A2 2 0 1 0 20 18A2 2 0 1 0 16 18Z" },
  {
    d: "M18.125 11H18M18.25 11C18.25 11.1381 18.1381 11.25 18 11.25C17.8619 11.25 17.75 11.1381 17.75 11C17.75 10.8619 17.8619 10.75 18 10.75C18.1381 10.75 18.25 10.8619 18.25 11Z",
    roundCap: true,
  },
  {
    d: "M18.125 6H18M18.25 6C18.25 6.13807 18.1381 6.25 18 6.25C17.8619 6.25 17.75 6.13807 17.75 6C17.75 5.86193 17.8619 5.75 18 5.75C18.1381 5.75 18.25 5.86193 18.25 6Z",
    roundCap: true,
  },
]);

/** Closed pull request, from the same family as the open glyph (`git-pull-request-closed`). */
export const GitPullRequestClosedIcon = createHugeicon("GitPullRequestClosedIcon", [
  { d: "M6 8L6 16", round: true },
  { d: "M18 11L18 16", round: true },
  { d: "M4 18A2 2 0 1 0 8 18A2 2 0 1 0 4 18Z" },
  { d: "M4 6A2 2 0 1 0 8 6A2 2 0 1 0 4 6Z" },
  { d: "M16 18A2 2 0 1 0 20 18A2 2 0 1 0 16 18Z" },
  { d: "M20 4L18 6M18 6L16 8M18 6L20 8M18 6L16 4", round: true },
]);

/** TODO: Saved logins: the browser vault key (`key-01`). */
export const Key01Icon = createHugeicon("Key01Icon", [
  {
    d: "M15.5 14.5C18.8137 14.5 21.5 11.8137 21.5 8.5C21.5 5.18629 18.8137 2.5 15.5 2.5C12.1863 2.5 9.5 5.18629 9.5 8.5C9.5 9.38041 9.68962 10.2165 10.0303 10.9697L2.5 18.5V21.5H5.5V19.5H7.5V17.5H9.5L13.0303 13.9697C13.7835 14.3104 14.6196 14.5 15.5 14.5Z",
    round: true,
  },
  { d: "M17.5 6.5L16.5 7.5", round: true },
]);

/** TODO: Camera: copy a browser screenshot (`camera-01`). */
export const Camera01Icon = createHugeicon("Camera01Icon", [
  {
    d: "M12.6974 3.5H11.303C10.5884 3.5 10.2311 3.5 9.91067 3.612C9.71499 3.68039 9.53113 3.77879 9.36568 3.90367C9.09474 4.10816 8.89655 4.40544 8.50018 5L8.50017 5.00001C8.29717 5.30453 7.99794 5.75337 7.87867 5.87871C7.58314 6.18927 7.19563 6.39666 6.77329 6.47029C6.60284 6.5 6.41985 6.5 6.05387 6.5C5.07379 6.5 4.58376 6.5 4.18307 6.61342C3.18074 6.89716 2.39734 7.68055 2.1136 8.68289C2.00018 9.08357 2.00018 9.57361 2.00018 10.5537V14.5C2.00018 17.3284 2.00018 18.7426 2.87886 19.6213C3.75754 20.5 5.17176 20.5 8.00018 20.5H16.0002C18.8286 20.5 20.2428 20.5 21.1215 19.6213C22.0002 18.7426 22.0002 17.3284 22.0002 14.5V10.5537C22.0002 9.57361 22.0002 9.08357 21.8868 8.68289C21.603 7.68055 20.8196 6.89716 19.8173 6.61342C19.4166 6.5 18.9266 6.5 17.9465 6.5C17.5805 6.5 17.3975 6.5 17.2271 6.47029C16.8047 6.39666 16.4172 6.18927 16.1217 5.87871C16.0024 5.75336 15.7032 5.30451 15.5002 5C15.1038 4.40544 14.9056 4.10816 14.6347 3.90367C14.4692 3.77879 14.2854 3.68039 14.0897 3.612C13.7693 3.5 13.412 3.5 12.6974 3.5Z",
    round: true,
  },
  {
    d: "M16.0002 13C16.0002 15.2091 14.2093 17 12.0002 17C9.79104 17 8.00018 15.2091 8.00018 13C8.00018 10.7909 9.79104 9 12.0002 9C14.2093 9 16.0002 10.7909 16.0002 13Z",
    round: true,
  },
  {
    d: "M19.1252 9.5H19.0002M19.2502 9.5C19.2502 9.63807 19.1383 9.75 19.0002 9.75C18.8621 9.75 18.7502 9.63807 18.7502 9.5C18.7502 9.36193 18.8621 9.25 19.0002 9.25C19.1383 9.25 19.2502 9.36193 19.2502 9.5Z",
    roundCap: true,
  },
]);

/** TODO: Three dots: the browser actions menu (`more-horizontal`). */
export const MoreHorizontalIcon = createHugeicon("MoreHorizontalIcon", [
  {
    d: "M6.00449 12.5V12M18.0045 12.5V12M12.0045 12.5V12M7.00449 12.5C7.00449 11.9477 6.55677 11.5 6.00449 11.5C5.4522 11.5 5.00449 11.9477 5.00449 12.5C5.00449 13.0523 5.4522 13.5 6.00449 13.5C6.55677 13.5 7.00449 13.0523 7.00449 12.5ZM19.0045 12.5C19.0045 11.9477 18.5568 11.5 18.0045 11.5C17.4522 11.5 17.0045 11.9477 17.0045 12.5C17.0045 13.0523 17.4522 13.5 18.0045 13.5C18.5568 13.5 19.0045 13.0523 19.0045 12.5ZM13.0045 12.5C13.0045 11.9477 12.5568 11.5 12.0045 11.5C11.4522 11.5 11.0045 11.9477 11.0045 12.5C11.0045 13.0523 11.4522 13.5 12.0045 13.5C12.5568 13.5 13.0045 13.0523 13.0045 12.5Z",
    round: true,
  },
]);

/** Steer: send a queued follow-up into the running turn (`corner-down-right`). */
export const CornerDownRightIcon = createHugeicon("CornerDownRightIcon", [
  { d: "M19 15H12C8.22876 15 6.34315 15 5.17157 13.8284C4 12.6569 4 10.7712 4 7V4", round: true },
  { d: "M15 20C15 20 20 16.3176 20 15C20 13.6824 15 10 15 10", round: true },
]);

/** Transcript thinking indicator (`ai-brain-01`). */
export const AiBrain01Icon = createHugeicon("AiBrain01Icon", [
  {
    d: "M7 4.5C5.34315 4.5 4 5.84315 4 7.5C4 8.06866 4.15822 8.60037 4.43304 9.0535C3.04727 9.31855 2 10.537 2 12C2 13.463 3.04727 14.6814 4.43304 14.9465M7 4.5C7 3.11929 8.11929 2 9.5 2C10.8807 2 12 3.11929 12 4.5V19.5C12 20.8807 10.8807 22 9.5 22C8.11929 22 7 20.8807 7 19.5C5.34315 19.5 4 18.1569 4 16.5C4 15.9313 4.15822 15.3996 4.43304 14.9465M7 4.5C7 5.31791 7.39278 6.04408 8 6.50018M4.43304 14.9465C4.78948 14.3588 5.34207 13.9032 6 13.6707",
    round: true,
  },
  {
    d: "M17 19.4999C18.6569 19.4999 20 18.1567 20 16.4999C20 15.9312 19.8418 15.3995 19.567 14.9464C20.9527 14.6813 22 13.4629 22 11.9999C22 10.5369 20.9527 9.31843 19.567 9.05338M17 19.4999C17 20.8806 15.8807 21.9999 14.5 21.9999C13.1193 21.9999 12 20.8806 12 19.4999L12 4.49988C12 3.11917 13.1193 1.99988 14.5 1.99988C15.8807 1.99988 17 3.11917 17 4.49988C18.6569 4.49988 20 5.84302 20 7.49988C20 8.06854 19.8418 8.60024 19.567 9.05338M17 19.4999C17 18.682 16.6072 17.9558 16 17.4997M19.567 9.05338C19.2105 9.64109 18.6579 10.0966 18 10.3292",
    round: true,
  },
]);

/** Live transcript work duration. */
export const HammerIcon = createHugeicon("HammerIcon", [
  {
    d: "M12 8.5L3.12132 17.3787C2.72349 17.7765 2.5 18.3161 2.5 18.8787C2.5 20.0503 3.44975 21 4.62132 21C5.18393 21 5.72349 20.7765 6.12132 20.3787L15 11.5",
    round: true,
  },
  {
    d: "M16.1207 5.03693L20.3682 9.3197C21.014 9.97093 21.3369 10.2966 21.4435 10.6774C21.5188 10.9467 21.5188 11.2317 21.4435 11.501C21.3369 11.8819 21.014 12.2075 20.3682 12.8587C19.7223 13.51 19.3994 13.8356 19.0216 13.943C18.7546 14.019 18.4719 14.019 18.2048 13.943C17.8271 13.8356 17.5042 13.51 16.8583 12.8587L10.0245 5.96802C8.99015 4.92507 8.47297 4.40359 8.50109 3.94831C8.51495 3.7239 8.60259 3.51054 8.75017 3.34197C9.04956 3 9.78095 3 11.2437 3C12.4209 3 13.0095 3 13.5574 3.16035C13.8406 3.24325 14.1139 3.3574 14.3723 3.50071C14.8721 3.77792 15.2883 4.19759 16.1207 5.03693Z",
  },
]);

/** Transcript loading indicator. */
export const Loading03Icon = createHugeicon("Loading03Icon", [
  { d: "M12 3V6", roundCap: true },
  { d: "M12 18V21", roundCap: true },
  { d: "M21 12L18 12", roundCap: true },
  { d: "M6 12L3 12", roundCap: true },
  { d: "M18.3635 5.63672L16.2422 7.75804", roundCap: true },
  { d: "M7.75804 16.2422L5.63672 18.3635", roundCap: true },
  { d: "M18.3635 18.3635L16.2422 16.2422", roundCap: true },
  { d: "M7.75804 7.75804L5.63672 5.63672", roundCap: true },
]);

/** Message delivery verification indicator. */
export const MessageSearch01Icon = createHugeicon("MessageSearch01Icon", [
  {
    d: "M12 3.00366C11.4383 3.01203 10.3789 3.03449 9.8294 3.07102C5.64639 3.34908 2.31441 6.72832 2.04024 10.9707C1.98659 11.8009 1.98659 12.6606 2.04024 13.4908C2.1401 15.0359 2.82343 16.4665 3.62791 17.6746C4.09501 18.5203 3.78674 19.5758 3.30021 20.4978C2.94941 21.1625 2.77401 21.4949 2.91484 21.735C3.05568 21.9752 3.37026 21.9828 3.99943 21.9981C5.24367 22.0284 6.08268 21.6757 6.74868 21.1846C7.1264 20.906 7.31527 20.7668 7.44544 20.7508C7.5756 20.7347 7.83177 20.8403 8.34401 21.0512C8.8044 21.2408 9.33896 21.3579 9.8294 21.3905C11.2536 21.4851 12.7435 21.4853 14.1706 21.3905C18.3536 21.1124 21.6856 17.7332 21.9598 13.4908C21.9915 13.0001 22.0044 12.4991 21.9987 11.9999",
    round: true,
  },
  { d: "M8.5 15H15.5M8.5 10H12", round: true },
  {
    d: "M20.2649 7.27042L22 9M21.1714 5.08571C21.1714 3.38152 19.7899 2 18.0857 2C16.3815 2 15 3.38152 15 5.08571C15 6.78991 16.3815 8.17143 18.0857 8.17143C19.7899 8.17143 21.1714 6.78991 21.1714 5.08571Z",
    round: true,
  },
]);

/** Activity: clear read chats from Priority. */
export const EraserIcon = createHugeicon("EraserIcon", [
  {
    d: "M8.73792 7.78021L4.84693 11.7574C3.67722 12.953 3.09236 13.5508 3.01263 14.2802C2.99579 14.4343 2.99579 14.5899 3.01263 14.744C3.09236 15.4733 3.67722 16.0711 4.84693 17.2668L4.99601 17.4191C5.62049 18.0575 5.93274 18.3766 6.30638 18.5911C6.5236 18.7157 6.75482 18.8134 6.99505 18.882C7.40827 19 7.85149 19 8.73792 19C9.62436 19 10.0676 19 10.4808 18.882C10.721 18.8134 10.9522 18.7157 11.1695 18.5911C11.5431 18.3766 11.8554 18.0575 12.4798 17.4191L15.3239 14.5121M8.73792 7.78021L12.3199 4.12313C13.7065 2.70754 14.3997 1.99974 15.2627 2C16.1256 2.00026 16.8185 2.70846 18.2042 4.12487L18.9473 4.8845C20.3159 6.28342 21.0002 6.98288 21 7.85008C20.9997 8.71728 20.315 9.41633 18.9456 10.8144L15.3239 14.5121M8.73792 7.78021L15.3239 14.5121",
    round: true,
  },
  { d: "M10 22L21 22", round: true },
]);

// ── Design canvas ─────────────────────────────────────────────────────────
// The canvas editor, its library and page icons, and the canvas entry points. Shared concepts
// (folder, plus, more, expand/collapse, the side-panel glyphs) reuse the entries above.

/** Canvas, wherever it is named: rail, sidebar, header, dock tab, library, chat (`paint-board`). */
export const PaintBoardIcon = createHugeicon("PaintBoardIcon", [
  {
    d: "M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C12.8417 22 14 22.1163 14 21C14 20.391 13.6832 19.9212 13.3686 19.4544C12.9082 18.7715 12.4523 18.0953 13 17C13.6667 15.6667 14.7778 15.6667 16.4815 15.6667C17.3334 15.6667 18.3334 15.6667 19.5 15.5C21.601 15.1999 22 13.9084 22 12Z",
  },
  { d: "M8 8.5A1.5 1.5 0 1 0 11 8.5A1.5 1.5 0 1 0 8 8.5Z" },
  { d: "M15 9.5A1.5 1.5 0 1 0 18 9.5A1.5 1.5 0 1 0 15 9.5Z" },
  {
    d: "M7.125 15H7M7.25 15C7.25 15.1381 7.13807 15.25 7 15.25C6.86193 15.25 6.75 15.1381 6.75 15C6.75 14.8619 6.86193 14.75 7 14.75C7.13807 14.75 7.25 14.8619 7.25 15Z",
    round: true,
  },
]);

/** Canvas Move tool (V): select and move layers (`cursor-01`). */
export const Cursor01Icon = createHugeicon("Cursor01Icon", [
  {
    d: "M5.10772 14.3857L5.58594 7.91256C5.61875 7.46854 5.64642 7.05187 5.67232 6.66186C5.85017 3.98379 5.94481 2.55876 7.04807 2.10979C8.15132 1.66082 9.2022 2.61969 11.1771 4.42168C11.4647 4.68413 11.772 4.96446 12.1018 5.26093L16.9102 9.58273C18.2626 10.7983 18.9389 11.4062 18.9934 11.9885C19.0309 12.3882 18.9067 12.7862 18.6489 13.0924C18.2733 13.5385 17.3734 13.6473 15.5737 13.8647C14.8156 13.9563 14.4365 14.0021 14.2073 14.2038C14.0479 14.344 13.9376 14.5321 13.8925 14.7404C13.8277 15.0399 13.9707 15.3964 14.2567 16.1095L15.7394 19.8058C15.9107 20.2328 15.9963 20.4464 15.995 20.6429C15.9932 20.9078 15.8865 21.1609 15.6986 21.3462C15.5591 21.4837 15.3471 21.57 14.9232 21.7425C14.4993 21.915 14.2873 22.0013 14.0921 22C13.8292 21.9982 13.5778 21.8907 13.3939 21.7015C13.2574 21.561 13.1717 21.3475 13.0004 20.9204L11.5177 17.2241C11.2317 16.5111 11.0887 16.1545 10.8355 15.9844C10.6595 15.8662 10.4503 15.8081 10.239 15.8187C9.935 15.834 9.63074 16.0663 9.02224 16.5308C7.57763 17.6337 6.85532 18.1851 6.27746 18.1269C5.88085 18.0871 5.51701 17.8877 5.26831 17.574C4.90595 17.1169 4.9732 16.2065 5.10772 14.3857Z",
    roundJoin: true,
  },
]);

/** Canvas Hand tool (H): pan the canvas (`hand`). */
export const HandIcon = createHugeicon("HandIcon", [
  {
    d: "M18.5 11.5V8.75C18.5 7.7835 19.2835 7 20.25 7C21.2165 7 22 7.7835 22 8.75V14.8C22 18.7765 18.7764 22 14.8 22H12.0588M8 14L5.61507 11.2176C5.22468 10.7621 4.65476 10.5 4.05489 10.5H3.91898C2.85916 10.5 2 11.3592 2 12.419C2 12.7978 2.11214 13.1682 2.32229 13.4834L5.7812 18.6718C7.16738 20.7511 9.50102 22 12 22",
    round: true,
  },
  {
    d: "M18.5 8.5V5.75C18.5 4.7835 17.7165 4 16.75 4C15.7835 4 15 4.7835 15 5.75V10.5",
    round: true,
  },
  {
    d: "M15 10.5V3.75C15 2.7835 14.2165 2 13.25 2C12.2835 2 11.5 2.7835 11.5 3.75V10",
    round: true,
  },
  { d: "M11.5 10V5.75C11.5 4.7835 10.7165 4 9.75 4C8.7835 4 8 4.7835 8 5.75V14", round: true },
]);

/** Canvas Frame tool (F), and frame rows in the layers panel and inspector (`frame`). */
export const FrameIcon = createHugeicon("FrameIcon", [
  { d: "M2 6H22M2 18H22", round: true },
  { d: "M6 22L6 2M18 22V2", round: true },
]);

/** Canvas Rectangle tool (R), and container rows in the layers panel (`rectangular`). */
export const RectangularIcon = createHugeicon("RectangularIcon", [
  {
    d: "M2 12C2 9.19974 2 7.79961 2.54497 6.73005C3.02433 5.78924 3.78924 5.02433 4.73005 4.54497C5.79961 4 7.19974 4 10 4H14C16.8003 4 18.2004 4 19.27 4.54497C20.2108 5.02433 20.9757 5.78924 21.455 6.73005C22 7.79961 22 9.19974 22 12C22 14.8003 22 16.2004 21.455 17.27C20.9757 18.2108 20.2108 18.9757 19.27 19.455C18.2004 20 16.8003 20 14 20H10C7.19974 20 5.79961 20 4.73005 19.455C3.78924 18.9757 3.02433 18.2108 2.54497 17.27C2 16.2004 2 14.8003 2 12Z",
    roundJoin: true,
  },
]);

/** Canvas Text tool (T), and text rows in the layers panel and inspector (`text`). */
export const TextIcon = createHugeicon("TextIcon", [
  { d: "M15 21.001H9", round: true },
  {
    d: "M12 3.00001V21.0008M12 3.00001C13.3874 3.00001 15.1695 3.03055 16.5884 3.17649C17.1885 3.2382 17.4886 3.26906 17.7541 3.37791C18.3066 3.60429 18.7518 4.10063 18.9194 4.67681C19 4.95382 19 5.26992 19 5.90215M12 3.00001C10.6126 3.00001 8.83047 3.03055 7.41161 3.17649C6.8115 3.2382 6.51144 3.26906 6.24586 3.37791C5.69344 3.60429 5.24816 4.10063 5.08057 4.67681C5 4.95382 5 5.26992 5 5.90215",
    roundCap: true,
  },
]);

/** Canvas images: insert image, image layers, cover marker, Image page icon (`image-01`). */
export const Image01Icon = createHugeicon("Image01Icon", [
  { d: "M6 7.5A1.5 1.5 0 1 0 9 7.5A1.5 1.5 0 1 0 6 7.5Z", round: true },
  {
    d: "M2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12Z",
  },
  { d: "M5 21C9.37246 15.775 14.2741 8.88406 21.4975 13.5424" },
]);

/** Canvas Comment tool (C) (`comment-01`). */
export const Comment01Icon = createHugeicon("Comment01Icon", [
  { d: "M8 13.5H16M8 8.5H12", round: true },
  {
    d: "M6.09881 19C4.7987 18.8721 3.82475 18.4816 3.17157 17.8284C2 16.6569 2 14.7712 2 11V10.5C2 6.72876 2 4.84315 3.17157 3.67157C4.34315 2.5 6.22876 2.5 10 2.5H14C17.7712 2.5 19.6569 2.5 20.8284 3.67157C22 4.84315 22 6.72876 22 10.5V11C22 14.7712 22 16.6569 20.8284 17.8284C19.6569 19 17.7712 19 14 19C13.4395 19.0125 12.9931 19.0551 12.5546 19.155C11.3562 19.4309 10.2465 20.0441 9.14987 20.5789C7.58729 21.3408 6.806 21.7218 6.31569 21.3651C5.37769 20.6665 6.29454 18.5019 6.5 17.5",
    roundCap: true,
  },
]);

/** Canvas undo (`undo-03`). */
export const Undo03Icon = createHugeicon("Undo03Icon", [
  { d: "M3 8H15C18.3137 8 21 10.6863 21 14C21 17.3137 18.3137 20 15 20H11", round: true },
  {
    d: "M7 4L5.8462 4.87652C3.94873 6.31801 3 7.03875 3 8C3 8.96125 3.94873 9.68199 5.8462 11.1235L7 12",
    round: true,
  },
]);

/** Canvas redo (`redo-03`). */
export const Redo03Icon = createHugeicon("Redo03Icon", [
  { d: "M21 8H9C5.68629 8 3 10.6863 3 14C3 17.3137 5.68629 20 9 20H13", round: true },
  {
    d: "M17 4L18.1538 4.87652C20.0513 6.31801 21 7.03875 21 8C21 8.96125 20.0513 9.68199 18.1538 11.1235L17 12",
    round: true,
  },
]);

/** Canvas vectors: inline SVG layers and the Vector page icon (`pen-tool-03`). */
export const PenTool03Icon = createHugeicon("PenTool03Icon", [
  { d: "M9.5 14.5L2.5 21.5", round: true },
  {
    d: "M10.5 14.5C10.5 15.0523 10.0523 15.5 9.5 15.5C8.94772 15.5 8.5 15.0523 8.5 14.5C8.5 13.9477 8.94772 13.5 9.5 13.5C10.0523 13.5 10.5 13.9477 10.5 14.5Z",
    round: true,
  },
  {
    d: "M18.5 12L16.7377 16.0281C15.8875 17.9715 15.4623 18.9432 14.6623 19.5664C13.8622 20.1896 12.816 20.364 10.7236 20.7127L3 22C2.44772 22 2 21.5523 2 21L3.28727 13.2764C3.636 11.184 3.81036 10.1378 4.43358 9.33773C5.0568 8.53765 6.02849 8.11254 7.97187 7.26231L12 5.5",
    round: true,
  },
  {
    d: "M18.3787 11.8787L12.1213 5.62132C11.7235 5.2235 11.5 4.68393 11.5 4.12132C11.5 2.94975 12.4497 2 13.6213 2C14.1839 2 14.7235 2.2235 15.1213 2.62132L21.3787 8.87868C21.7765 9.2765 22 9.81607 22 10.3787C22 11.5503 21.0503 12.5 19.8787 12.5C19.3161 12.5 18.7765 12.2765 18.3787 11.8787Z",
    round: true,
  },
]);

/** Canvas layer shown (click to hide) (`view`). */
export const ViewIcon = createHugeicon("ViewIcon", [
  {
    d: "M21.544 11.045C21.848 11.4713 22 11.6845 22 12C22 12.3155 21.848 12.5287 21.544 12.955C20.1779 14.8706 16.6892 19 12 19C7.31078 19 3.8221 14.8706 2.45604 12.955C2.15201 12.5287 2 12.3155 2 12C2 11.6845 2.15201 11.4713 2.45604 11.045C3.8221 9.12944 7.31078 5 12 5C16.6892 5 20.1779 9.12944 21.544 11.045Z",
  },
  {
    d: "M15 12C15 10.3431 13.6569 9 12 9C10.3431 9 9 10.3431 9 12C9 13.6569 10.3431 15 12 15C13.6569 15 15 13.6569 15 12Z",
  },
]);

/** Canvas layer hidden (`view-off-slash`). */
export const ViewOffSlashIcon = createHugeicon("ViewOffSlashIcon", [
  {
    d: "M19.439 15.439C20.3636 14.5212 21.0775 13.6091 21.544 12.955C21.848 12.5287 22 12.3155 22 12C22 11.6845 21.848 11.4713 21.544 11.045C20.1779 9.12944 16.6892 5 12 5C11.0922 5 10.2294 5.15476 9.41827 5.41827M6.74742 6.74742C4.73118 8.1072 3.24215 9.94266 2.45604 11.045C2.15201 11.4713 2 11.6845 2 12C2 12.3155 2.15201 12.5287 2.45604 12.955C3.8221 14.8706 7.31078 19 12 19C13.9908 19 15.7651 18.2557 17.2526 17.2526",
    round: true,
  },
  {
    d: "M9.85786 10C9.32783 10.53 9 11.2623 9 12.0711C9 13.6887 10.3113 15 11.9289 15C12.7377 15 13.47 14.6722 14 14.1421",
    roundCap: true,
  },
  { d: "M3 3L21 21", round: true },
]);

/** Canvas layer or frame locked (`square-lock-02`). */
export const SquareLock02Icon = createHugeicon("SquareLock02Icon", [
  {
    d: "M12 14.5V17.5M13 14.5C13 15.0523 12.5523 15.5 12 15.5C11.4477 15.5 11 15.0523 11 14.5C11 13.9477 11.4477 13.5 12 13.5C12.5523 13.5 13 13.9477 13 14.5Z",
    round: true,
  },
  {
    d: "M16.5 9V6.5C16.5 4.01472 14.4853 2 12 2C9.51471 2 7.49999 4.01472 7.49999 6.5V9",
    round: true,
  },
  {
    d: "M4.2678 18.8447C4.49268 20.515 5.87612 21.8235 7.55965 21.9009C8.97627 21.966 10.4153 22 12 22C13.5847 22 15.0237 21.966 16.4403 21.9009C18.1239 21.8235 19.5073 20.515 19.7322 18.8447C19.8789 17.7547 20 16.6376 20 15.5C20 14.3624 19.8789 13.2453 19.7322 12.1553C19.5073 10.485 18.1239 9.17649 16.4403 9.09909C15.0237 9.03397 13.5847 9 12 9C10.4153 9 8.97627 9.03397 7.55965 9.09909C5.87612 9.17649 4.49268 10.485 4.2678 12.1553C4.12104 13.2453 3.99999 14.3624 3.99999 15.5C3.99999 16.6376 4.12104 17.7547 4.2678 18.8447Z",
    round: true,
  },
]);

/** Canvas layer unlocked (click to lock) (`square-unlock-02`). */
export const SquareUnlock02Icon = createHugeicon("SquareUnlock02Icon", [
  {
    d: "M12 14.5V17.5M13 14.5C13 15.0523 12.5523 15.5 12 15.5C11.4477 15.5 11 15.0523 11 14.5C11 13.9477 11.4477 13.5 12 13.5C12.5523 13.5 13 13.9477 13 14.5Z",
    round: true,
  },
  { d: "M7.5 9V6.5C7.5 4.01472 9.51472 2 12 2C13.9593 2 15.8664 3.25221 16.5 5", round: true },
  {
    d: "M4.26781 18.8447C4.49269 20.515 5.87613 21.8235 7.55966 21.9009C8.97627 21.966 10.4153 22 12 22C13.5847 22 15.0237 21.966 16.4403 21.9009C18.1239 21.8235 19.5073 20.515 19.7322 18.8447C19.879 17.7547 20 16.6376 20 15.5C20 14.3624 19.879 13.2453 19.7322 12.1553C19.5073 10.485 18.1239 9.17649 16.4403 9.09909C15.0237 9.03397 13.5847 9 12 9C10.4153 9 8.97627 9.03397 7.55966 9.09909C5.87613 9.17649 4.49269 10.485 4.26781 12.1553C4.12104 13.2453 4 14.3624 4 15.5C4 16.6376 4.12104 17.7547 4.26781 18.8447Z",
    round: true,
  },
]);

/** Canvas inspector: resize to fit the content (`arrow-shrink`). */
export const ArrowShrinkIcon = createHugeicon("ArrowShrinkIcon", [
  {
    d: "M14.2297 17.9947C14.2192 17.2447 13.704 14.7612 14.2305 14.2347C14.7571 13.7083 17.2398 14.2247 17.9895 14.2355M20.9995 20.9981L14.6147 14.6146",
    round: true,
  },
  {
    d: "M9.76961 17.9944C9.78011 17.2445 10.2953 14.761 9.76881 14.2344C9.24228 13.708 6.75956 14.2245 6.00985 14.2352M2.99981 20.9978L9.38459 14.6144",
    round: true,
  },
  {
    d: "M6.00746 9.76133C6.7572 9.7709 9.24073 10.2832 9.76644 9.75585C10.2921 9.22853 9.77265 6.74581 9.76097 5.99592M9.37696 9.36743L3.00176 3.00244",
    round: true,
  },
  {
    d: "M17.9916 9.76133C17.2419 9.7709 14.7584 10.2832 14.2326 9.75585C13.707 9.22853 14.2264 6.74581 14.2381 5.99592M14.6221 9.36743L20.9973 3.00244",
    round: true,
  },
]);

/** Canvas inspector: resize to fill the parent (`arrow-expand`). */
export const ArrowExpandIcon = createHugeicon("ArrowExpandIcon", [
  {
    d: "M8.00001 3.09779C8.00001 3.09779 4.03375 2.74194 3.38784 3.38785C2.74192 4.03375 3.09784 8 3.09784 8",
    round: true,
  },
  {
    d: "M8.00001 20.9022C8.00001 20.9022 4.03375 21.2581 3.38784 20.6122C2.74192 19.9662 3.09784 16 3.09784 16",
    round: true,
  },
  {
    d: "M16 3.09779C16 3.09779 19.9663 2.74194 20.6122 3.38785C21.2581 4.03375 20.9022 8 20.9022 8",
    round: true,
  },
  {
    d: "M16 20.9022C16 20.9022 19.9663 21.2581 20.6122 20.6122C21.2581 19.9662 20.9022 16 20.9022 16",
    round: true,
  },
  { d: "M14.0107 9.99847L20.0625 3.94678", round: true },
  { d: "M9.99696 14.0024L3.63966 20.3807", round: true },
  { d: "M9.99732 10.0024L3.84571 3.85889", round: true },
  { d: "M13.9795 14.0024L20.5279 20.4983", round: true },
]);

/** Canvas inspector: align left edges (`align-left`). */
export const AlignLeftIcon = createHugeicon("AlignLeftIcon", [
  {
    d: "M8.00232 7.5C8.00232 6.65611 7.91895 5.68211 8.75232 5.20096C9.10039 5 9.5677 5 10.5023 5H11.5023C12.4369 5 12.9042 5 13.2523 5.20096C14.0857 5.68211 14.0023 6.65611 14.0023 7.5C14.0023 8.34389 14.0857 9.31789 13.2523 9.79904C12.9042 10 12.4369 10 11.5023 10H10.5023C9.5677 10 9.10039 10 8.75232 9.79904C7.91895 9.31789 8.00232 8.34389 8.00232 7.5Z",
    round: true,
  },
  {
    d: "M8.00232 16.5C8.00232 15.6561 7.91895 14.6821 8.75232 14.201C9.10039 14 9.5677 14 10.5023 14H17.5023C18.4369 14 18.9042 14 19.2523 14.201C20.0857 14.6821 20.0023 15.6561 20.0023 16.5C20.0023 17.3439 20.0857 18.3179 19.2523 18.799C18.9042 19 18.4369 19 17.5023 19H10.5023C9.5677 19 9.10039 19 8.75232 18.799C7.91895 18.3179 8.00232 17.3439 8.00232 16.5Z",
    round: true,
  },
  { d: "M4 2V22", round: true },
]);

/** Canvas inspector: align horizontal centers (`align-horizontal-center`). */
export const AlignHorizontalCenterIcon = createHugeicon("AlignHorizontalCenterIcon", [
  { d: "M12 19L12 22", round: true },
  { d: "M12 10L12 14", round: true },
  { d: "M12 2L12 5", round: true },
  {
    d: "M8.00036 7.5C8.00036 6.65611 7.91699 5.68211 8.75036 5.20096C9.09844 5 9.56575 5 10.5004 5H13.5004C14.435 5 14.9023 5 15.2504 5.20096C16.0837 5.68211 16.0004 6.65611 16.0004 7.5C16.0004 8.34389 16.0837 9.31789 15.2504 9.79904C14.9023 10 14.435 10 13.5004 10H10.5004C9.56575 10 9.09844 10 8.75036 9.79904C7.91699 9.31789 8.00036 8.34389 8.00036 7.5Z",
    round: true,
  },
  {
    d: "M4.00036 16.5C4.00036 15.6561 3.91699 14.6821 4.75036 14.201C5.09844 14 5.56575 14 6.50036 14H17.5004C18.435 14 18.9023 14 19.2504 14.201C20.0837 14.6821 20.0004 15.6561 20.0004 16.5C20.0004 17.3439 20.0837 18.3179 19.2504 18.799C18.9023 19 18.435 19 17.5004 19H6.50036C5.56575 19 5.09844 19 4.75036 18.799C3.91699 18.3179 4.00036 17.3439 4.00036 16.5Z",
    round: true,
  },
]);

/** Canvas inspector: align right edges (`align-right`). */
export const AlignRightIcon = createHugeicon("AlignRightIcon", [
  {
    d: "M10.0004 7.5C10.0004 6.65611 9.91699 5.68211 10.7504 5.20096C11.0984 5 11.5657 5 12.5004 5H13.5004C14.435 5 14.9023 5 15.2504 5.20096C16.0837 5.68211 16.0004 6.65611 16.0004 7.5C16.0004 8.34389 16.0837 9.31789 15.2504 9.79904C14.9023 10 14.435 10 13.5004 10H12.5004C11.5657 10 11.0984 10 10.7504 9.79904C9.91699 9.31789 10.0004 8.34389 10.0004 7.5Z",
    round: true,
  },
  {
    d: "M4.00036 16.5C4.00036 15.6561 3.91699 14.6821 4.75036 14.201C5.09844 14 5.56575 14 6.50036 14H13.5004C14.435 14 14.9023 14 15.2504 14.201C16.0837 14.6821 16.0004 15.6561 16.0004 16.5C16.0004 17.3439 16.0837 18.3179 15.2504 18.799C14.9023 19 14.435 19 13.5004 19H6.50036C5.56575 19 5.09844 19 4.75036 18.799C3.91699 18.3179 4.00036 17.3439 4.00036 16.5Z",
    round: true,
  },
  { d: "M20 2V22", round: true },
]);

/** Canvas inspector: align top edges (`align-top`). */
export const AlignTopIcon = createHugeicon("AlignTopIcon", [
  {
    d: "M16.502 7.99988C17.3458 7.99988 18.3198 7.9165 18.801 8.74988C19.002 9.09795 19.002 9.56526 19.002 10.4999V11.4999C19.002 12.4345 19.002 12.9018 18.801 13.2499C18.3198 14.0832 17.3458 13.9999 16.502 13.9999C15.6581 13.9999 14.6841 14.0832 14.2029 13.2499C14.002 12.9018 14.002 12.4345 14.002 11.4999L14.002 10.4999C14.002 9.56526 14.002 9.09795 14.2029 8.74988C14.6841 7.9165 15.6581 7.99988 16.502 7.99988Z",
    round: true,
  },
  {
    d: "M7.50195 7.99988C8.34585 7.99988 9.31984 7.9165 9.80099 8.74988C10.002 9.09795 10.002 9.56526 10.002 10.4999L10.002 17.4999C10.002 18.4345 10.002 18.9018 9.80099 19.2499C9.31984 20.0832 8.34585 19.9999 7.50195 19.9999C6.65806 19.9999 5.68406 20.0832 5.20292 19.2499C5.00195 18.9018 5.00195 18.4345 5.00195 17.4999L5.00195 10.4999C5.00195 9.56526 5.00195 9.09795 5.20292 8.74988C5.68406 7.9165 6.65806 7.99988 7.50195 7.99988Z",
    round: true,
  },
  { d: "M22 4L2 4", round: true },
]);

/** Canvas inspector: align vertical centers (`align-vertical-center`). */
export const AlignVerticalCenterIcon = createHugeicon("AlignVerticalCenterIcon", [
  {
    d: "M16.5 8.00232C17.3439 8.00232 18.3179 7.91895 18.799 8.75232C19 9.10039 19 9.5677 19 10.5023V13.5023C19 14.4369 19 14.9042 18.799 15.2523C18.3179 16.0857 17.3439 16.0023 16.5 16.0023C15.6561 16.0023 14.6821 16.0857 14.201 15.2523C14 14.9042 14 14.4369 14 13.5023L14 10.5023C14 9.5677 14 9.10039 14.201 8.75232C14.6821 7.91895 15.6561 8.00232 16.5 8.00232Z",
    round: true,
  },
  {
    d: "M7.5 4.00232C8.34389 4.00232 9.31789 3.91895 9.79904 4.75232C10 5.10039 10 5.5677 10 6.50232L10 17.5023C10 18.4369 10 18.9042 9.79904 19.2523C9.31789 20.0857 8.34389 20.0023 7.5 20.0023C6.65611 20.0023 5.68211 20.0857 5.20096 19.2523C5 18.9042 5 18.4369 5 17.5023L5 6.50232C5 5.5677 5 5.10039 5.20096 4.75232C5.68211 3.91895 6.65611 4.00232 7.5 4.00232Z",
    round: true,
  },
  { d: "M5 12H2", round: true },
  { d: "M14 12L10 12", round: true },
  { d: "M22 12L19 12", round: true },
]);

/** Canvas inspector: align bottom edges (`align-bottom`). */
export const AlignBottomIcon = createHugeicon("AlignBottomIcon", [
  {
    d: "M16.502 10.0023C17.3458 10.0023 18.3198 9.91895 18.801 10.7523C19.002 11.1004 19.002 11.5677 19.002 12.5023V13.5023C19.002 14.4369 19.002 14.9042 18.801 15.2523C18.3198 16.0857 17.3458 16.0023 16.502 16.0023C15.6581 16.0023 14.6841 16.0857 14.2029 15.2523C14.002 14.9042 14.002 14.4369 14.002 13.5023L14.002 12.5023C14.002 11.5677 14.002 11.1004 14.2029 10.7523C14.6841 9.91895 15.6581 10.0023 16.502 10.0023Z",
    round: true,
  },
  {
    d: "M7.50195 4.00232C8.34585 4.00232 9.31984 3.91895 9.80099 4.75232C10.002 5.10039 10.002 5.5677 10.002 6.50232L10.002 13.5023C10.002 14.4369 10.002 14.9042 9.80099 15.2523C9.31984 16.0857 8.34585 16.0023 7.50195 16.0023C6.65806 16.0023 5.68406 16.0857 5.20292 15.2523C5.00195 14.9042 5.00195 14.4369 5.00195 13.5023L5.00195 6.50232C5.00195 5.5677 5.00195 5.10039 5.20292 4.75232C5.68406 3.91895 6.65806 4.00232 7.50195 4.00232Z",
    round: true,
  },
  { d: "M22 20L2 20", round: true },
]);

/** Canvas inspector: rotation (layer and gradient angle) (`rotate-01`). */
export const Rotate01Icon = createHugeicon("Rotate01Icon", [
  {
    d: "M20.0092 2V5.13219C20.0092 5.42605 19.6418 5.55908 19.4537 5.33333C17.6226 3.2875 14.9617 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12",
    round: true,
  },
]);

/** Canvas inspector: rotate 90° (`rotate-360`). */
export const Rotate360Icon = createHugeicon("Rotate360Icon", [
  {
    d: "M20.4371 12.5061C23.4219 7.00258 22.0614 3.26685 16.9548 3C13.2433 3.07086 9.41471 5.07063 6.35871 8.16433C3.79408 10.7606 1.26891 14.479 2.1959 18.018C2.40059 18.7994 2.79969 19.3318 3.43015 19.8328C5.12441 21.1791 6.7874 21.2976 9.99031 20.5113C13.2339 19.5257 15.2448 18.0408 16.9404 16.5217M16.9404 16.5217C16.9421 16.5201 16.9439 16.5185 16.9457 16.5169C16.9489 16.5141 16.9468 16.5087 16.9425 16.5087C16.9393 16.5087 16.937 16.512 16.9381 16.515C16.9389 16.5173 16.9396 16.5195 16.9404 16.5217ZM16.9404 16.5217C17.3108 17.6169 17.0762 18.5944 16.4385 20.5113",
    round: true,
  },
]);

/** Canvas inspector: flex row direction (`arrow-right-02`). */
export const ArrowRight02Icon = createHugeicon("ArrowRight02Icon", [
  { d: "M18.5 12L4.99997 12", round: true },
  { d: "M13 18C13 18 19 13.5811 19 12C19 10.4188 13 6 13 6", round: true },
]);

/** Canvas inspector: flex column direction and the underline offset (`arrow-down-02`). */
export const ArrowDown02Icon = createHugeicon("ArrowDown02Icon", [
  { d: "M12 18.502V5.00195", round: true },
  {
    d: "M18 13.002C18 13.002 13.5811 19.0019 12 19.002C10.4188 19.002 6 13.002 6 13.002",
    round: true,
  },
]);

/** Canvas inspector: flex wrap (`corner-down-left`). */
export const CornerDownLeftIcon = createHugeicon("CornerDownLeftIcon", [
  { d: "M5 15H12C15.7712 15 17.6569 15 18.8284 13.8284C20 12.6569 20 10.7712 20 7V4", round: true },
  { d: "M8.99996 20C8.99996 20 4.00001 16.3176 4 15C3.99999 13.6824 9 10 9 10", round: true },
]);

/** Canvas inspector: gap between items in a row (`separator-vertical`). */
export const SeparatorVerticalIcon = createHugeicon("SeparatorVerticalIcon", [
  { d: "M11.9923 3L11.9923 21", round: true },
  {
    d: "M6.99216 8C6.99216 8 2.9922 11.0639 2.99219 12C2.99218 12.9362 6.99219 16 6.99219 16",
    round: true,
  },
  {
    d: "M16.9922 8C16.9922 8 20.9922 11.0639 20.9922 12C20.9922 12.9362 16.9922 16 16.9922 16",
    round: true,
  },
]);

/** Canvas inspector: gap between items in a column (`separator-horizontal`). */
export const SeparatorHorizontalIcon = createHugeicon("SeparatorHorizontalIcon", [
  { d: "M8 17C8 17 10.946 21 12 21C13.0541 21 16 17 16 17", round: true },
  { d: "M8 6.99997C8 6.99997 10.946 3.00001 12 3C13.0541 2.99999 16 7 16 7", round: true },
  { d: "M3 12H21", round: true },
]);

const ARROW_LEFT_TO_LINE_PATHS: readonly HugeiconPath[] = [
  { d: "M8 12L21 12", round: true },
  { d: "M3 6L3 18", roundCap: true },
  { d: "M12 7C12 7 7.00001 10.6824 7 12C6.99999 13.3176 12 17 12 17", round: true },
];

/** Canvas inspector: left padding (`arrow-left-to-line`). */
export const ArrowLeftToLineIcon = createHugeicon("ArrowLeftToLineIcon", ARROW_LEFT_TO_LINE_PATHS);

/** Canvas inspector: right padding (`arrow-right-to-line`: arrow-left-to-line, mirrored). */
export const ArrowRightToLineIcon = createHugeicon(
  "ArrowRightToLineIcon",
  ARROW_LEFT_TO_LINE_PATHS,
  { mirror: true },
);

/** Canvas inspector: top padding (`arrow-up-to-line`). */
export const ArrowUpToLineIcon = createHugeicon("ArrowUpToLineIcon", [
  { d: "M12 8L12 21", round: true },
  { d: "M18 3L6 3", roundCap: true },
  { d: "M17 12C17 12 13.3176 7.00001 12 7C10.6824 6.99999 7 12 7 12", round: true },
]);

/** Canvas inspector: bottom padding (`arrow-down-to-line`). */
export const ArrowDownToLineIcon = createHugeicon("ArrowDownToLineIcon", [
  { d: "M12 16V3", round: true },
  { d: "M6 21H18", roundCap: true },
  { d: "M7 12C7 12 10.6824 17 12 17C13.3176 17 17 12 17 12", round: true },
]);

/** Canvas inspector: per-side padding, shadow spread and outline offset (`arrow-all-direction`). */
export const ArrowAllDirectionIcon = createHugeicon("ArrowAllDirectionIcon", [
  { d: "M11.9902 8.98595V3.31543", round: true },
  { d: "M11.9902 20.6705V15", round: true },
  { d: "M20.6702 12.0001L14.9999 11.9482", round: true },
  { d: "M9.00031 12.0001L3.33002 11.9482", round: true },
  {
    d: "M14.9999 5.99998C14.9999 5.99998 12.7904 3.00001 11.9999 3C11.2093 2.99999 8.99995 6 8.99995 6",
    round: true,
  },
  {
    d: "M5.99993 15C5.99993 15 2.99996 12.7905 2.99995 12C2.99994 11.2094 5.99995 9 5.99995 9",
    round: true,
  },
  {
    d: "M17.9999 9C17.9999 9 20.9999 11.2095 20.9999 12C20.9999 12.7906 17.9999 15 17.9999 15",
    round: true,
  },
  {
    d: "M8.99995 18C8.99995 18 11.2094 21 11.9999 21C12.7905 21 14.9999 18 14.9999 18",
    round: true,
  },
]);

/** Canvas inspector: corner radius, turned to each corner (`square-round-corner`). */
export const SquareRoundCornerIcon = createHugeicon("SquareRoundCornerIcon", [
  {
    d: "M21 15C21 17.3389 21 18.5083 20.4635 19.3621C20.1838 19.8073 19.8073 20.1838 19.3621 20.4635C18.5083 21 17.3389 21 15 21H10C6.70017 21 5.05025 21 4.02513 19.9749C3 18.9497 3 17.2998 3 14V9C3 6.66111 3 5.49167 3.53647 4.63789C3.81621 4.19267 4.19267 3.81621 4.63789 3.53647C5.49167 3 6.66111 3 9 3",
    round: true,
  },
  {
    d: "M21 11C20.7376 8.33208 20.1445 6.53625 18.8041 5.19588C17.4638 3.8555 15.6679 3.26242 13 3",
    round: true,
  },
]);

/** Canvas inspector: set each corner's radius (`border-none-02`). */
export const BorderNone02Icon = createHugeicon("BorderNone02Icon", [
  {
    d: "M6.3 2.75143C5.26076 2.94471 4.49591 3.28657 3.89124 3.89124C3.28657 4.49591 2.94471 5.26076 2.75143 6.3M17.7 2.75143C18.7392 2.94471 19.5041 3.28657 20.1088 3.89124C20.7134 4.49591 21.0553 5.26076 21.2486 6.3M13.9 2.50495C13.3156 2.5 12.6839 2.5 12 2.5C11.3161 2.5 10.6844 2.5 10.1 2.50495M21.495 10.1C21.5 10.6844 21.5 11.3161 21.5 12C21.5 12.6839 21.5 13.3156 21.495 13.9001M2.50495 10.1C2.5 10.6844 2.5 11.3161 2.5 12C2.5 12.6839 2.5 13.3156 2.50496 13.9001M2.75143 17.7C2.94471 18.7392 3.28657 19.5041 3.89124 20.1088C4.49591 20.7134 5.26076 21.0553 6.3 21.2486M21.2486 17.7C21.0553 18.7392 20.7134 19.5041 20.1088 20.1088C19.5041 20.7134 18.7392 21.0553 17.7 21.2486M13.9 21.495C13.3156 21.5 12.6839 21.5 12 21.5C11.3162 21.5 10.6845 21.5 10.1002 21.495",
    round: true,
  },
]);

/** Canvas inspector: border, outline and text stroke widths (`solid-line-01`). */
export const SolidLine01Icon = createHugeicon("SolidLine01Icon", [
  { d: "M2.5 12L21.5002 12", round: true },
]);

/** Canvas inspector: font size (`text-font`). */
export const TextFontIcon = createHugeicon("TextFontIcon", [
  {
    d: "M14 19L11.1069 10.7479C9.76348 6.91597 9.09177 5 8 5C6.90823 5 6.23652 6.91597 4.89309 10.7479L2 19M4.5 12H11.5",
    round: true,
  },
  {
    d: "M21.9692 13.9392V18.4392M21.9692 13.9392C22.0164 13.1161 22.0182 12.4891 21.9194 11.9773C21.6864 10.7709 20.4258 10.0439 19.206 9.89599C18.0385 9.75447 17.1015 10.055 16.1535 11.4363M21.9692 13.9392L19.1256 13.9392C18.6887 13.9392 18.2481 13.9603 17.8272 14.0773C15.2545 14.7925 15.4431 18.4003 18.0233 18.845C18.3099 18.8944 18.6025 18.9156 18.8927 18.9026C19.5703 18.8724 20.1955 18.545 20.7321 18.1301C21.3605 17.644 21.9692 16.9655 21.9692 15.9392V13.9392Z",
    round: true,
  },
]);

/** Canvas inspector: line height (`paragraph-spacing`). */
export const ParagraphSpacingIcon = createHugeicon("ParagraphSpacingIcon", [
  { d: "M3 2H21", round: true },
  { d: "M3 22H21", round: true },
  {
    d: "M9.47266 8.50877L11.2737 6.37445C11.6424 5.93292 12.2676 5.92911 12.6732 6.37445L14.4529 8.50877M11.9734 7.08442V11.4079L11.9719 16.9993M14.4727 15.575L12.6716 17.7093C12.3029 18.1508 11.6777 18.1546 11.2721 17.7093L9.4924 15.575",
    round: true,
  },
]);

/** Canvas inspector: letter spacing (`letter-spacing`). */
export const LetterSpacingIcon = createHugeicon("LetterSpacingIcon", [
  { d: "M2 22V2", roundCap: true },
  { d: "M22 22V2", roundCap: true },
  {
    d: "M7 18L10.6534 7.48635C10.9447 6.81279 11.4878 5.99657 11.9467 6.00001C12.6263 6.00511 12.9827 6.70758 13.3774 7.48635C13.7721 8.26513 17 18 17 18M9.01312 12.9912L14.8945 12.9293",
    round: true,
  },
]);

/** Canvas inspector: align text left (`text-align-left`). */
export const TextAlignLeftIcon = createHugeicon("TextAlignLeftIcon", [
  { d: "M3 3H21", round: true },
  { d: "M3 9H11", round: true },
  { d: "M3 15H21", round: true },
  { d: "M3 21H11", round: true },
]);

/** Canvas inspector: center text (`text-align-center`). */
export const TextAlignCenterIcon = createHugeicon("TextAlignCenterIcon", [
  { d: "M3 3H21", round: true },
  { d: "M8 9H16", round: true },
  { d: "M3 15H21", round: true },
  { d: "M8 21H16", round: true },
]);

/** Canvas inspector: align text right (`text-align-right`). */
export const TextAlignRightIcon = createHugeicon("TextAlignRightIcon", [
  { d: "M3 3H21", round: true },
  { d: "M13 9H21", round: true },
  { d: "M3 15H21", round: true },
  { d: "M13 21H21", round: true },
]);

/** Canvas inspector: justify text (`text-align-justify-center`). */
export const TextAlignJustifyCenterIcon = createHugeicon("TextAlignJustifyCenterIcon", [
  { d: "M3 3H21", round: true },
  { d: "M3 9H21", round: true },
  { d: "M3 15H21", round: true },
  { d: "M3 21H21", round: true },
]);

/** Canvas inspector: text at the top of its box (`align-box-top-center`). */
export const AlignBoxTopCenterIcon = createHugeicon("AlignBoxTopCenterIcon", [
  {
    d: "M3 11C3 7.25027 3 5.3754 3.95491 4.06107C4.26331 3.6366 4.6366 3.26331 5.06107 2.95491C6.3754 2 8.25027 2 12 2C15.7497 2 17.6246 2 18.9389 2.95491C19.3634 3.26331 19.7367 3.6366 20.0451 4.06107C21 5.3754 21 7.25027 21 11V13C21 16.7497 21 18.6246 20.0451 19.9389C19.7367 20.3634 19.3634 20.7367 18.9389 21.0451C17.6246 22 15.7497 22 12 22C8.25027 22 6.3754 22 5.06107 21.0451C4.6366 20.7367 4.26331 20.3634 3.95491 19.9389C3 18.6246 3 16.7497 3 13V11Z",
    round: true,
  },
  { d: "M16 7H8M13.5 12H10.5", round: true },
]);

/** Canvas inspector: text in the middle of its box (`align-box-middle-center`). */
export const AlignBoxMiddleCenterIcon = createHugeicon("AlignBoxMiddleCenterIcon", [
  {
    d: "M3 11C3 7.25027 3 5.3754 3.95491 4.06107C4.26331 3.6366 4.6366 3.26331 5.06107 2.95491C6.3754 2 8.25027 2 12 2C15.7497 2 17.6246 2 18.9389 2.95491C19.3634 3.26331 19.7367 3.6366 20.0451 4.06107C21 5.3754 21 7.25027 21 11V13C21 16.7497 21 18.6246 20.0451 19.9389C19.7367 20.3634 19.3634 20.7367 18.9389 21.0451C17.6246 22 15.7497 22 12 22C8.25027 22 6.3754 22 5.06107 21.0451C4.6366 20.7367 4.26331 20.3634 3.95491 19.9389C3 18.6246 3 16.7497 3 13V11Z",
    round: true,
  },
  { d: "M16 9.5L8 9.5M13.5 14.5H10.5", round: true },
]);

/** Canvas inspector: text at the bottom of its box (`align-box-bottom-center`). */
export const AlignBoxBottomCenterIcon = createHugeicon("AlignBoxBottomCenterIcon", [
  {
    d: "M3 11C3 7.25027 3 5.3754 3.95491 4.06107C4.26331 3.6366 4.6366 3.26331 5.06107 2.95491C6.3754 2 8.25027 2 12 2C15.7497 2 17.6246 2 18.9389 2.95491C19.3634 3.26331 19.7367 3.6366 20.0451 4.06107C21 5.3754 21 7.25027 21 11V13C21 16.7497 21 18.6246 20.0451 19.9389C19.7367 20.3634 19.3634 20.7367 18.9389 21.0451C17.6246 22 15.7497 22 12 22C8.25027 22 6.3754 22 5.06107 21.0451C4.6366 20.7367 4.26331 20.3634 3.95491 19.9389C3 18.6246 3 16.7497 3 13V11Z",
    round: true,
  },
  { d: "M16 12H8M13.5 17H10.5", round: true },
]);

/** Canvas inspector: text formatting options (`paragraph`). */
export const ParagraphIcon = createHugeicon("ParagraphIcon", [
  {
    d: "M15 3V21M15 3H10M15 3H21M10 12H7.5C5.01472 12 3 9.98528 3 7.5C3 5.01472 5.01472 3 7.5 3H10M10 12V3M10 12V21",
    round: true,
  },
]);

/** Canvas inspector: shadow blur (`blur`). */
export const BlurIcon = createHugeicon("BlurIcon", [
  {
    d: "M12.5926 2.21C12.2371 1.93 11.7433 1.93 11.3877 2.21C9.51122 3.66 3.97049 8.39 4.00012 13.9C4.00012 18.36 7.58531 22 12.0001 22C16.4149 22 20 18.37 20 13.91C20.0099 8.48 14.4593 3.67 12.5926 2.21Z",
  },
  { d: "M12 2V22", round: true },
  { d: "M12 19L20 15M12 14.1806L19 10.5M12 9.36145L16.5727 7", roundJoin: true },
]);

/** Canvas inspector: pick a colour from the screen (`color-picker`). */
export const ColorPickerIcon = createHugeicon("ColorPickerIcon", [
  {
    d: "M13.435 7L7.15915 13.2759M7.15915 13.2759L4.82728 15.6077C3.92569 16.5093 3.47489 16.9601 3.23745 17.5334C3 18.1066 3 18.7441 3 20.0192V21H3.98082C5.25586 21 5.89338 21 6.46663 20.7626C7.03988 20.5251 7.49068 20.0743 8.39227 19.1727L14.2891 13.2759M7.15915 13.2759H14.2891M14.2891 13.2759L17 10.565",
    round: true,
  },
  {
    d: "M19.2087 8.38869L20.82 10M19.2087 8.38869L20.0705 7.52682C20.363 7.23431 20.5093 7.08805 20.611 6.94529C21.1297 6.21676 21.1297 5.23953 20.611 4.511C20.5093 4.36824 20.363 4.22198 20.0705 3.92947C19.778 3.63697 19.6318 3.4907 19.489 3.38905C18.7605 2.87032 17.7832 2.87032 17.0547 3.38905C16.912 3.4907 16.7657 3.63695 16.4732 3.92947L15.6113 4.79133M19.2087 8.38869L15.6113 4.79133M14 3.18002L15.6113 4.79133",
    round: true,
  },
]);

/** Canvas: close a comment, remove a colour or a style (`cancel-01`). */
export const Cancel01Icon = createHugeicon("Cancel01Icon", [
  { d: "M18 6L6.00081 17.9992M17.9992 18L6 6.00085", round: true },
]);

/** Canvas: copy a colour or the selection's code (`copy-01`). */
export const Copy01Icon = createHugeicon("Copy01Icon", [
  {
    d: "M7.5 14.5C7.5 11.2002 7.5 9.55025 8.52513 8.52513C9.55025 7.5 11.2002 7.5 14.5 7.5C17.7998 7.5 19.4497 7.5 20.4749 8.52513C21.5 9.55025 21.5 11.2002 21.5 14.5C21.5 17.7998 21.5 19.4497 20.4749 20.4749C19.4497 21.5 17.7998 21.5 14.5 21.5C11.2002 21.5 9.55025 21.5 8.52513 20.4749C7.5 19.4497 7.5 17.7998 7.5 14.5Z",
    round: true,
  },
  {
    d: "M7.5 16.5C6.10355 16.5 5.40533 16.5 4.84402 16.3036C3.83866 15.9518 3.0482 15.1613 2.69641 14.156C2.5 13.5947 2.5 12.8964 2.5 11.5V9.5C2.5 6.20017 2.5 4.55025 3.52513 3.52513C4.55025 2.5 6.20017 2.5 9.5 2.5H11.5C12.8964 2.5 13.5947 2.5 14.156 2.69641C15.1613 3.0482 15.9518 3.83866 16.3036 4.84402C16.5 5.40533 16.5 6.10355 16.5 7.5",
    round: true,
  },
]);

/** Canvas: the current page, a copied value and a resolved comment (`tick-02`). */
export const Tick02Icon = createHugeicon("Tick02Icon", [
  { d: "M5 14L8.5 17.5L19 6.5", round: true },
]);

/** Canvas: resolve a comment thread (`checkmark-circle-02`). */
export const CheckmarkCircle02Icon = createHugeicon("CheckmarkCircle02Icon", [
  {
    d: "M22 12C22 6.47715 17.5228 2 12 2C6.47715 2 2 6.47715 2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12Z",
  },
  { d: "M8 12.5L10.5 15L16 9", round: true },
]);

/** Canvas: restore a turn's changes, reopen a resolved comment (`undo`). */
export const UndoIcon = createHugeicon("UndoIcon", [
  {
    d: "M3 12C3 16.9706 7.02944 21 12 21C16.9706 21 21 16.9706 21 12C21 7.02944 16.9706 3 12 3C8.79275 3 5.97733 4.67765 4.38341 7.20327M3.29339 3.00076L3.46556 5.05452C3.58958 6.53384 3.65159 7.27349 4.13359 7.68914C4.61559 8.10479 5.32673 8.03185 6.74899 7.88595L8.79339 7.67625",
    round: true,
  },
]);

/** Canvas inspector: remove a row or a layout (`minus-sign`). */
export const MinusSignIcon = createHugeicon("MinusSignIcon", [{ d: "M20 12L4 12", round: true }]);

/** Canvas inspector: drag a fill, shadow or export row to reorder it (`drag-drop-vertical`). */
export const DragDropVerticalIcon = createHugeicon("DragDropVerticalIcon", [
  {
    d: "M16 6C16 6.55228 15.5523 7 15 7C14.4477 7 14 6.55228 14 6C14 5.44772 14.4477 5 15 5C15.5523 5 16 5.44772 16 6Z",
    round: true,
  },
  {
    d: "M10 6C10 6.55228 9.55228 7 9 7C8.44772 7 8 6.55228 8 6C8 5.44772 8.44772 5 9 5C9.55228 5 10 5.44772 10 6Z",
    round: true,
  },
  {
    d: "M16 18C16 18.5523 15.5523 19 15 19C14.4477 19 14 18.5523 14 18C14 17.4477 14.4477 17 15 17C15.5523 17 16 17.4477 16 18Z",
    round: true,
  },
  {
    d: "M16 12C16 12.5523 15.5523 13 15 13C14.4477 13 14 12.5523 14 12C14 11.4477 14.4477 11 15 11C15.5523 11 16 11.4477 16 12Z",
    round: true,
  },
  {
    d: "M10 18C10 18.5523 9.55228 19 9 19C8.44772 19 8 18.5523 8 18C8 17.4477 8.44772 17 9 17C9.55228 17 10 17.4477 10 18Z",
    round: true,
  },
  {
    d: "M10 12C10 12.5523 9.55228 13 9 13C8.44772 13 8 12.5523 8 12C8 11.4477 8.44772 11 9 11C9.55228 11 10 11.4477 10 12Z",
    round: true,
  },
]);

/** Canvas font picker: favourite fonts (filled when on) (`star`). */
export const StarIcon = createHugeicon("StarIcon", [
  {
    d: "M13.7276 3.44418L15.4874 6.99288C15.7274 7.48687 16.3673 7.9607 16.9073 8.05143L20.0969 8.58575C22.1367 8.92853 22.6167 10.4206 21.1468 11.8925L18.6671 14.3927C18.2471 14.8161 18.0172 15.6327 18.1471 16.2175L18.8571 19.3125C19.417 21.7623 18.1271 22.71 15.9774 21.4296L12.9877 19.6452C12.4478 19.3226 11.5579 19.3226 11.0079 19.6452L8.01827 21.4296C5.8785 22.71 4.57865 21.7522 5.13859 19.3125L5.84851 16.2175C5.97849 15.6327 5.74852 14.8161 5.32856 14.3927L2.84884 11.8925C1.389 10.4206 1.85895 8.92853 3.89872 8.58575L7.08837 8.05143C7.61831 7.9607 8.25824 7.48687 8.49821 6.99288L10.258 3.44418C11.2179 1.51861 12.7777 1.51861 13.7276 3.44418Z",
    round: true,
  },
]);

/** Canvas comments: send (`arrow-up-02`). */
export const ArrowUp02Icon = createHugeicon("ArrowUp02Icon", [
  { d: "M12 5.5V19", round: true },
  { d: "M18 11C18 11 13.5811 5.00001 12 5C10.4188 4.99999 6 11 6 11", round: true },
]);

/** Canvas: back to the library (`arrow-left-02`). */
export const ArrowLeft02Icon = createHugeicon("ArrowLeft02Icon", [
  { d: "M5.5 12.002H19", round: true },
  {
    d: "M10.9999 18.002C10.9999 18.002 4.99998 13.583 4.99997 12.0019C4.99996 10.4208 11 6.00195 11 6.00195",
    round: true,
  },
]);

/** Canvas comments: sort and filter (`filter`). */
export const FilterIcon = createHugeicon("FilterIcon", [
  {
    d: "M8.85746 12.5061C6.36901 10.6456 4.59564 8.59915 3.62734 7.44867C3.3276 7.09253 3.22938 6.8319 3.17033 6.3728C2.96811 4.8008 2.86701 4.0148 3.32795 3.5074C3.7889 3 4.60404 3 6.23433 3H17.7657C19.396 3 20.2111 3 20.672 3.5074C21.133 4.0148 21.0319 4.8008 20.8297 6.37281C20.7706 6.83191 20.6724 7.09254 20.3726 7.44867C19.403 8.60062 17.6261 10.6507 15.1326 12.5135C14.907 12.6821 14.7583 12.9567 14.7307 13.2614C14.4837 15.992 14.2559 17.4876 14.1141 18.2442C13.8853 19.4657 12.1532 20.2006 11.226 20.8563C10.6741 21.2466 10.0043 20.782 9.93278 20.1778C9.79643 19.0261 9.53961 16.6864 9.25927 13.2614C9.23409 12.9539 9.08486 12.6761 8.85746 12.5061Z",
    round: true,
  },
]);

/** Canvas comments: the user's avatar when no initial is known (`user`). */
export const UserIcon = createHugeicon("UserIcon", [
  {
    d: "M20 21.0001C19.713 17.269 16.7289 14.3151 12.995 14.0662L12 13.9999C11.6446 14.0096 11.3134 14.0225 11.0008 14.0378C7.3 14.2192 4.28417 17.3057 4 21.0001",
    round: true,
  },
  { d: "M8 6.99988A4 4 0 1 0 16 6.99988A4 4 0 1 0 8 6.99988Z", round: true },
]);

/** Canvas comments: an agent's avatar when its provider is unknown (`bot`). */
export const BotIcon = createHugeicon("BotIcon", [
  {
    d: "M13 7H11C8.19108 7 6.78661 7 5.77772 7.67412C5.34096 7.96596 4.96596 8.34096 4.67412 8.77772C4 9.78661 4 11.1911 4 14C4 16.8089 4 18.2134 4.67412 19.2223C4.96596 19.659 5.34096 20.034 5.77772 20.3259C6.78661 21 8.19108 21 11 21H13C15.8089 21 17.2134 21 18.2223 20.3259C18.659 20.034 19.034 19.659 19.3259 19.2223C20 18.2134 20 16.8089 20 14C20 11.1911 20 9.78661 19.3259 8.77772C19.034 8.34096 18.659 7.96596 18.2223 7.67412C17.2134 7 15.8089 7 13 7Z",
    round: true,
  },
  { d: "M4 14H2", round: true },
  { d: "M10 17H14", round: true },
  { d: "M22 14H20", round: true },
  { d: "M15 11V13", round: true },
  { d: "M9 11V13", round: true },
  { d: "M12 7C12 5.11438 12 4.17157 11.4142 3.58579C10.8284 3 9.88562 3 8 3", round: true },
]);

/** Canvas library: grid view (`grid-view`). */
export const GridViewIcon = createHugeicon("GridViewIcon", [
  {
    d: "M3.88884 9.66294C4.39329 10 5.09552 10 6.49998 10C7.90445 10 8.60668 10 9.11113 9.66294C9.32951 9.51702 9.51701 9.32952 9.66292 9.11114C9.99998 8.60669 9.99998 7.90446 9.99998 6.5C9.99998 5.09554 9.99998 4.39331 9.66292 3.88886C9.51701 3.67048 9.32951 3.48298 9.11113 3.33706C8.60668 3 7.90445 3 6.49998 3C5.09552 3 4.39329 3 3.88884 3.33706C3.67046 3.48298 3.48296 3.67048 3.33705 3.88886C2.99998 4.39331 2.99998 5.09554 2.99998 6.5C2.99998 7.90446 2.99998 8.60669 3.33705 9.11114C3.48296 9.32952 3.67046 9.51702 3.88884 9.66294Z",
    roundJoin: true,
  },
  {
    d: "M14.8888 9.66294C15.3933 10 16.0955 10 17.5 10C18.9044 10 19.6067 10 20.1111 9.66294C20.3295 9.51702 20.517 9.32952 20.6629 9.11114C21 8.60669 21 7.90446 21 6.5C21 5.09554 21 4.39331 20.6629 3.88886C20.517 3.67048 20.3295 3.48298 20.1111 3.33706C19.6067 3 18.9044 3 17.5 3C16.0955 3 15.3933 3 14.8888 3.33706C14.6705 3.48298 14.483 3.67048 14.337 3.88886C14 4.39331 14 5.09554 14 6.5C14 7.90446 14 8.60669 14.337 9.11114C14.483 9.32952 14.6705 9.51702 14.8888 9.66294Z",
    roundJoin: true,
  },
  {
    d: "M3.88884 20.6629C4.39329 21 5.09552 21 6.49998 21C7.90445 21 8.60668 21 9.11113 20.6629C9.32951 20.517 9.51701 20.3295 9.66292 20.1111C9.99998 19.6067 9.99998 18.9045 9.99998 17.5C9.99998 16.0955 9.99998 15.3933 9.66292 14.8889C9.51701 14.6705 9.32951 14.483 9.11113 14.3371C8.60668 14 7.90445 14 6.49998 14C5.09552 14 4.39329 14 3.88884 14.3371C3.67046 14.483 3.48296 14.6705 3.33705 14.8889C2.99998 15.3933 2.99998 16.0955 2.99998 17.5C2.99998 18.9045 2.99998 19.6067 3.33705 20.1111C3.48296 20.3295 3.67046 20.517 3.88884 20.6629Z",
    roundJoin: true,
  },
  {
    d: "M14.8888 20.6629C15.3933 21 16.0955 21 17.5 21C18.9044 21 19.6067 21 20.1111 20.6629C20.3295 20.517 20.517 20.3295 20.6629 20.1111C21 19.6067 21 18.9045 21 17.5C21 16.0955 21 15.3933 20.6629 14.8889C20.517 14.6705 20.3295 14.483 20.1111 14.3371C19.6067 14 18.9044 14 17.5 14C16.0955 14 15.3933 14 14.8888 14.3371C14.6705 14.483 14.483 14.6705 14.337 14.8889C14 15.3933 14 16.0955 14 17.5C14 18.9045 14 19.6067 14.337 20.1111C14.483 20.3295 14.6705 20.517 14.8888 20.6629Z",
    roundJoin: true,
  },
]);

/** Canvas library: list view (`left-to-right-list-bullet`). */
export const LeftToRightListBulletIcon = createHugeicon("LeftToRightListBulletIcon", [
  { d: "M8 5.5L20 5.5", roundCap: true },
  { d: "M8 12.5L20 12.5", roundCap: true },
  { d: "M8 19.5L20 19.5", roundCap: true },
  {
    d: "M4.375 5.5H4.25M4.5 5.5C4.5 5.63807 4.38807 5.75 4.25 5.75C4.11193 5.75 4 5.63807 4 5.5C4 5.36193 4.11193 5.25 4.25 5.25C4.38807 5.25 4.5 5.36193 4.5 5.5Z",
    round: true,
  },
  {
    d: "M4.375 12.5H4.25M4.5 12.5C4.5 12.6381 4.38807 12.75 4.25 12.75C4.11193 12.75 4 12.6381 4 12.5C4 12.3619 4.11193 12.25 4.25 12.25C4.38807 12.25 4.5 12.3619 4.5 12.5Z",
    round: true,
  },
  {
    d: "M4.375 19.5H4.25M4.5 19.5C4.5 19.6381 4.38807 19.75 4.25 19.75C4.11193 19.75 4 19.6381 4 19.5C4 19.3619 4.11193 19.25 4.25 19.25C4.38807 19.25 4.5 19.3619 4.5 19.5Z",
    round: true,
  },
]);

/** Canvas page icon: Pen (`pencil-line`). */
export const PencilLineIcon = createHugeicon("PencilLineIcon", [
  {
    d: "M3.49196 18.9853V20.5H5.00668C6.23293 20.5 6.84606 20.5 7.39737 20.2716C7.94868 20.0433 8.38223 19.6097 9.24932 18.7426L19.1133 8.87868C19.9958 7.99612 20.4371 7.55483 20.4859 7.01325C20.494 6.92372 20.494 6.83364 20.4859 6.74411C20.4371 6.20253 19.9958 5.76124 19.1133 4.87868C18.2307 3.99612 17.7894 3.55483 17.2479 3.50605C17.1583 3.49798 17.0682 3.49798 16.9787 3.50605C16.4371 3.55483 15.9958 3.99612 15.1133 4.87868L5.24932 14.7426C4.38223 15.6097 3.94868 16.0433 3.72032 16.5946C3.49196 17.1459 3.49196 17.759 3.49196 18.9853Z",
    round: true,
  },
  { d: "M13.4922 6.49902L17.4922 10.499", round: true },
  { d: "M12.4922 20.5H20.4922", round: true },
]);

/** Canvas page icon: Table (`table`). */
export const TableIcon = createHugeicon("TableIcon", [
  {
    d: "M3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088Z",
    round: true,
  },
  { d: "M2.5 9L21.5 9" },
  { d: "M2.5 13L21.5 13" },
  { d: "M2.5 17L21.5 17" },
  { d: "M12 21.5L12 9", roundCap: true },
]);

/** Canvas page icon: Slides (`presentation-01`). */
export const Presentation01Icon = createHugeicon("Presentation01Icon", [
  {
    d: "M2.5 11C2.5 13.8284 2.5 15.2426 3.37868 16.1213C4.25736 17 5.67157 17 8.5 17H15.5C18.3284 17 19.7426 17 20.6213 16.1213C21.5 15.2426 21.5 13.8284 21.5 11V8C21.5 5.17157 21.5 3.75736 20.6213 2.87868C19.7426 2 18.3284 2 15.5 2H8.5C5.67157 2 4.25736 2 3.37868 2.87868C2.5 3.75736 2.5 5.17157 2.5 8V11Z",
  },
  { d: "M7 22L12.0001 19L17 22", round: true },
  { d: "M12 17V22", roundCap: true },
]);

/** Canvas page icon: Plan (`route-01`). */
export const Route01Icon = createHugeicon("Route01Icon", [
  { d: "M15 5A3 3 0 1 0 21 5A3 3 0 1 0 15 5Z", round: true },
  { d: "M3 19A3 3 0 1 0 9 19A3 3 0 1 0 3 19Z", round: true },
  {
    d: "M12 5H8.5C6.567 5 5 6.567 5 8.5C5 10.433 6.567 12 8.5 12H15.5C17.433 12 19 13.567 19 15.5C19 17.433 17.433 19 15.5 19H12",
    round: true,
  },
]);

/** Canvas page icon: Bar chart (`chart-column`). */
export const ChartColumnIcon = createHugeicon("ChartColumnIcon", [
  { d: "M8 9V17", round: true },
  { d: "M13 5V17", round: true },
  { d: "M18 13V17", round: true },
  { d: "M3 3V13C3 16.7712 3 18.6569 4.17157 19.8284C5.34315 21 7.22876 21 11 21H21", round: true },
]);

/** Canvas page icon: Line chart (`chart-line-data-01`). */
export const ChartLineData01Icon = createHugeicon("ChartLineData01Icon", [
  {
    d: "M21 21H10C6.70017 21 5.05025 21 4.02513 19.9749C3 18.9497 3 17.2998 3 14V3",
    roundCap: true,
  },
  {
    d: "M5 20C5.43938 16.8438 7.67642 8.7643 10.4282 8.7643C12.3301 8.7643 12.8226 12.6353 14.6864 12.6353C17.8931 12.6353 17.4282 4 21 4",
    round: true,
  },
]);

/** Canvas page icon: Pie chart (`pie-chart`). */
export const PieChartIcon = createHugeicon("PieChartIcon", [
  {
    d: "M20.5 15.8278C17.9985 21.756 9.86407 23.4835 5.20143 18.8641C0.629484 14.3347 2.04493 6.12883 8.05653 3.5",
    roundCap: true,
  },
  {
    d: "M17.6831 12.5C19.5708 12.5 20.5146 12.5 21.1241 11.655C21.1469 11.6234 21.1848 11.5667 21.2052 11.5336C21.7527 10.6471 21.4705 9.966 20.9063 8.60378C20.3946 7.36853 19.6447 6.24615 18.6993 5.30073C17.7538 4.35531 16.6315 3.60536 15.3962 3.0937C14.034 2.52946 13.3529 2.24733 12.4664 2.79477C12.4333 2.81523 12.3766 2.85309 12.345 2.87587C11.5 3.4854 11.5 4.42922 11.5 6.31686V8.42748C11.5 10.3473 11.5 11.3072 12.0964 11.9036C12.6928 12.5 13.6527 12.5 15.5725 12.5H17.6831Z",
  },
]);

/** Canvas page icon: Phone (`smart-phone-01`). */
export const SmartPhone01Icon = createHugeicon("SmartPhone01Icon", [
  {
    d: "M13.5 2H10.5C8.14298 2 6.96447 2 6.23223 2.73223C5.5 3.46447 5.5 4.64298 5.5 7V17C5.5 19.357 5.5 20.5355 6.23223 21.2678C6.96447 22 8.14298 22 10.5 22H13.5C15.857 22 17.0355 22 17.7678 21.2678C18.5 20.5355 18.5 19.357 18.5 17V7C18.5 4.64298 18.5 3.46447 17.7678 2.73223C17.0355 2 15.857 2 13.5 2Z",
    round: true,
  },
  {
    d: "M12.125 19H12M12.25 19C12.25 19.1381 12.1381 19.25 12 19.25C11.8619 19.25 11.75 19.1381 11.75 19C11.75 18.8619 11.8619 18.75 12 18.75C12.1381 18.75 12.25 18.8619 12.25 19Z",
    round: true,
  },
]);

/** Canvas page icon: Dashboard (`dashboard-square-01`). */
export const DashboardSquare01Icon = createHugeicon("DashboardSquare01Icon", [
  {
    d: "M13.6903 19.4567C13.5 18.9973 13.5 18.4149 13.5 17.25C13.5 16.0851 13.5 15.5027 13.6903 15.0433C13.944 14.4307 14.4307 13.944 15.0433 13.6903C15.5027 13.5 16.0851 13.5 17.25 13.5C18.4149 13.5 18.9973 13.5 19.4567 13.6903C20.0693 13.944 20.556 14.4307 20.8097 15.0433C21 15.5027 21 16.0851 21 17.25C21 18.4149 21 18.9973 20.8097 19.4567C20.556 20.0693 20.0693 20.556 19.4567 20.8097C18.9973 21 18.4149 21 17.25 21C16.0851 21 15.5027 21 15.0433 20.8097C14.4307 20.556 13.944 20.0693 13.6903 19.4567Z",
    roundJoin: true,
  },
  {
    d: "M13.6903 8.95671C13.5 8.49728 13.5 7.91485 13.5 6.75C13.5 5.58515 13.5 5.00272 13.6903 4.54329C13.944 3.93072 14.4307 3.44404 15.0433 3.1903C15.5027 3 16.0851 3 17.25 3C18.4149 3 18.9973 3 19.4567 3.1903C20.0693 3.44404 20.556 3.93072 20.8097 4.54329C21 5.00272 21 5.58515 21 6.75C21 7.91485 21 8.49728 20.8097 8.95671C20.556 9.56928 20.0693 10.056 19.4567 10.3097C18.9973 10.5 18.4149 10.5 17.25 10.5C16.0851 10.5 15.5027 10.5 15.0433 10.3097C14.4307 10.056 13.944 9.56928 13.6903 8.95671Z",
    roundJoin: true,
  },
  {
    d: "M3.1903 19.4567C3 18.9973 3 18.4149 3 17.25C3 16.0851 3 15.5027 3.1903 15.0433C3.44404 14.4307 3.93072 13.944 4.54329 13.6903C5.00272 13.5 5.58515 13.5 6.75 13.5C7.91485 13.5 8.49728 13.5 8.95671 13.6903C9.56928 13.944 10.056 14.4307 10.3097 15.0433C10.5 15.5027 10.5 16.0851 10.5 17.25C10.5 18.4149 10.5 18.9973 10.3097 19.4567C10.056 20.0693 9.56928 20.556 8.95671 20.8097C8.49728 21 7.91485 21 6.75 21C5.58515 21 5.00272 21 4.54329 20.8097C3.93072 20.556 3.44404 20.0693 3.1903 19.4567Z",
    roundJoin: true,
  },
  {
    d: "M3.1903 8.95671C3 8.49728 3 7.91485 3 6.75C3 5.58515 3 5.00272 3.1903 4.54329C3.44404 3.93072 3.93072 3.44404 4.54329 3.1903C5.00272 3 5.58515 3 6.75 3C7.91485 3 8.49728 3 8.95671 3.1903C9.56928 3.44404 10.056 3.93072 10.3097 4.54329C10.5 5.00272 10.5 5.58515 10.5 6.75C10.5 7.91485 10.5 8.49728 10.3097 8.95671C10.056 9.56928 9.56928 10.056 8.95671 10.3097C8.49728 10.5 7.91485 10.5 6.75 10.5C5.58515 10.5 5.00272 10.5 4.54329 10.3097C3.93072 10.056 3.44404 9.56928 3.1903 8.95671Z",
    roundJoin: true,
  },
]);

/** Canvas page icon: Components (`component`). */
export const ComponentIcon = createHugeicon("ComponentIcon", [
  {
    d: "M9.19671 6.83999C9.33456 7.11818 9.59244 7.37605 10.1082 7.89181C10.6239 8.40756 10.8818 8.66544 11.16 8.80329C11.6893 9.06557 12.3107 9.06557 12.84 8.80329C13.1182 8.66544 13.3761 8.40756 13.8918 7.89181C14.4076 7.37605 14.6654 7.11818 14.8033 6.83999C15.0656 6.31071 15.0656 5.68929 14.8033 5.16001C14.6654 4.88182 14.4076 4.62395 13.8918 4.10819C13.3761 3.59244 13.1182 3.33456 12.84 3.19671C12.3107 2.93443 11.6893 2.93443 11.16 3.19671C10.8818 3.33456 10.6239 3.59244 10.1082 4.10819C9.59244 4.62395 9.33456 4.88182 9.19671 5.16001C8.93443 5.68929 8.93443 6.31071 9.19671 6.83999Z",
    roundJoin: true,
  },
  {
    d: "M3.19671 12.84C3.33456 13.1182 3.59244 13.3761 4.10819 13.8918C4.62395 14.4076 4.88182 14.6654 5.16001 14.8033C5.68929 15.0656 6.31071 15.0656 6.83999 14.8033C7.11818 14.6654 7.37605 14.4076 7.89181 13.8918C8.40756 13.3761 8.66544 13.1182 8.80329 12.84C9.06557 12.3107 9.06557 11.6893 8.80329 11.16C8.66544 10.8818 8.40756 10.6239 7.89181 10.1082C7.37605 9.59244 7.11818 9.33456 6.83999 9.19671C6.31071 8.93443 5.68929 8.93443 5.16001 9.19671C4.88182 9.33456 4.62395 9.59244 4.10819 10.1082C3.59244 10.6239 3.33456 10.8818 3.19671 11.16C2.93443 11.6893 2.93443 12.3107 3.19671 12.84Z",
    roundJoin: true,
  },
  {
    d: "M15.1967 12.84C15.3346 13.1182 15.5924 13.3761 16.1082 13.8918C16.6239 14.4076 16.8818 14.6654 17.16 14.8033C17.6893 15.0656 18.3107 15.0656 18.84 14.8033C19.1182 14.6654 19.3761 14.4076 19.8918 13.8918C20.4076 13.3761 20.6654 13.1182 20.8033 12.84C21.0656 12.3107 21.0656 11.6893 20.8033 11.16C20.6654 10.8818 20.4076 10.6239 19.8918 10.1082C19.3761 9.59244 19.1182 9.33456 18.84 9.19671C18.3107 8.93443 17.6893 8.93443 17.16 9.19671C16.8818 9.33456 16.6239 9.59244 16.1082 10.1082C15.5924 10.6239 15.3346 10.8818 15.1967 11.16C14.9344 11.6893 14.9344 12.3107 15.1967 12.84Z",
    roundJoin: true,
  },
  {
    d: "M9.19671 18.84C9.33456 19.1182 9.59244 19.3761 10.1082 19.8918C10.6239 20.4076 10.8818 20.6654 11.16 20.8033C11.6893 21.0656 12.3107 21.0656 12.84 20.8033C13.1182 20.6654 13.3761 20.4076 13.8918 19.8918C14.4076 19.3761 14.6654 19.1182 14.8033 18.84C15.0656 18.3107 15.0656 17.6893 14.8033 17.16C14.6654 16.8818 14.4076 16.6239 13.8918 16.1082C13.3761 15.5924 13.1182 15.3346 12.84 15.1967C12.3107 14.9344 11.6893 14.9344 11.16 15.1967C10.8818 15.3346 10.6239 15.5924 10.1082 16.1082C9.59244 16.6239 9.33456 16.8818 9.19671 17.16C8.93443 17.6893 8.93443 18.3107 9.19671 18.84Z",
    roundJoin: true,
  },
]);

/** Canvas page icon: Sparkle (`sparkles`). */
export const SparklesIcon = createHugeicon("SparklesIcon", [
  {
    d: "M15 2L15.5387 4.39157C15.9957 6.42015 17.5798 8.00431 19.6084 8.46127L22 9L19.6084 9.53873C17.5798 9.99569 15.9957 11.5798 15.5387 13.6084L15 16L14.4613 13.6084C14.0043 11.5798 12.4202 9.99569 10.3916 9.53873L8 9L10.3916 8.46127C12.4201 8.00431 14.0043 6.42015 14.4613 4.39158L15 2Z",
    roundJoin: true,
  },
  {
    d: "M7 12L7.38481 13.7083C7.71121 15.1572 8.84275 16.2888 10.2917 16.6152L12 17L10.2917 17.3848C8.84275 17.7112 7.71121 18.8427 7.38481 20.2917L7 22L6.61519 20.2917C6.28879 18.8427 5.15725 17.7112 3.70827 17.3848L2 17L3.70827 16.6152C5.15725 16.2888 6.28879 15.1573 6.61519 13.7083L7 12Z",
    roundJoin: true,
  },
]);

/** Canvas page icon: Archive (`archive-02`). */
export const Archive02Icon = createHugeicon("Archive02Icon", [
  {
    d: "M7 21H16.9999C19.3569 21 20.5354 21 21.2677 20.2678C21.9999 19.5355 21.9999 18.357 21.9999 16C21.9999 13.643 21.9999 12.4645 21.2677 11.7322C20.5354 11 19.3569 11 16.9999 11H7C4.64302 11 3.46453 11 2.7323 11.7322C2.00007 12.4644 2.00005 13.6429 2 15.9999C1.99995 18.357 1.99993 19.5355 2.73217 20.2677C3.4644 21 4.64294 21 7 21Z",
    round: true,
  },
  {
    d: "M4 11C4.00005 9.59977 4.00008 8.89966 4.27263 8.36485C4.5123 7.89455 4.89469 7.51218 5.365 7.27253C5.89981 7 6.59993 7 8.00015 7H16C17.4001 7 18.1002 7 18.635 7.27248C19.1054 7.51217 19.4878 7.89462 19.7275 8.36502C20 8.8998 20 9.59987 20 11",
    round: true,
  },
  {
    d: "M6 7C6.00004 5.5998 6.00006 4.89969 6.27259 4.3649C6.51227 3.89457 6.89467 3.51218 7.36501 3.27252C7.89981 3 8.59991 3 10.0001 3H14C15.4001 3 16.1002 3 16.635 3.27248C17.1054 3.51217 17.4878 3.89462 17.7275 4.36502C18 4.8998 18 5.59987 18 7",
    round: true,
  },
  {
    d: "M16 15L15.7 15.4C15.1111 16.1851 14.8167 16.5777 14.3944 16.7889C13.9721 17 13.4814 17 12.5 17H11.5C10.5186 17 10.0279 17 9.60557 16.7889C9.18328 16.5777 8.88885 16.1851 8.3 15.4L8 15",
    round: true,
  },
]);

/** Canvas: a page with no icon of its own (`file-02`). */
export const File02Icon = createHugeicon("File02Icon", [
  { d: "M8 17H16", round: true },
  { d: "M8 13H12", round: true },
  {
    d: "M13 2.5V3C13 5.82843 13 7.24264 13.8787 8.12132C14.7574 9 16.1716 9 19 9H19.5M20 10.6569V14C20 17.7712 20 19.6569 18.8284 20.8284C17.6569 22 15.7712 22 12 22C8.22876 22 6.34315 22 5.17157 20.8284C4 19.6569 4 17.7712 4 14V9.45584C4 6.21082 4 4.58831 4.88607 3.48933C5.06508 3.26731 5.26731 3.06508 5.48933 2.88607C6.58831 2 8.21082 2 11.4558 2C12.1614 2 12.5141 2 12.8372 2.11401C12.9044 2.13772 12.9702 2.165 13.0345 2.19575C13.3436 2.34355 13.593 2.593 14.0919 3.09188L18.8284 7.82843C19.4065 8.40649 19.6955 8.69552 19.8478 9.06306C20 9.4306 20 9.83935 20 10.6569Z",
    round: true,
  },
]);

/** Canvas: delete a page (`delete-02`). */
export const Delete02Icon = createHugeicon("Delete02Icon", [
  {
    d: "M19.5 5.5L18.8803 15.5251C18.7219 18.0864 18.6428 19.3671 18.0008 20.2879C17.6833 20.7431 17.2747 21.1273 16.8007 21.416C15.8421 22 14.559 22 11.9927 22C9.42312 22 8.1383 22 7.17905 21.4149C6.7048 21.1257 6.296 20.7408 5.97868 20.2848C5.33688 19.3626 5.25945 18.0801 5.10461 15.5152L4.5 5.5",
    roundCap: true,
  },
  {
    d: "M3 5.5H21M16.0557 5.5L15.3731 4.09173C14.9196 3.15626 14.6928 2.68852 14.3017 2.39681C14.215 2.3321 14.1231 2.27454 14.027 2.2247C13.5939 2 13.0741 2 12.0345 2C10.9688 2 10.436 2 9.99568 2.23412C9.8981 2.28601 9.80498 2.3459 9.71729 2.41317C9.32164 2.7167 9.10063 3.20155 8.65861 4.17126L8.05292 5.5",
    roundCap: true,
  },
  { d: "M9.5 16.5L9.5 10.5", roundCap: true },
  { d: "M14.5 16.5L14.5 10.5", roundCap: true },
]);

/** Canvas: rename a page (`pencil-edit-02`). */
export const PencilEdit02Icon = createHugeicon("PencilEdit02Icon", [
  {
    d: "M16.4249 4.60509L17.4149 3.6151C18.2351 2.79497 19.5648 2.79497 20.3849 3.6151C21.205 4.43524 21.205 5.76493 20.3849 6.58507L19.3949 7.57506M16.4249 4.60509L9.76558 11.2644C9.25807 11.772 8.89804 12.4078 8.72397 13.1041L8 16L10.8959 15.276C11.5922 15.102 12.228 14.7419 12.7356 14.2344L19.3949 7.57506M16.4249 4.60509L19.3949 7.57506",
    roundJoin: true,
  },
  {
    d: "M18.9999 13.5C18.9999 16.7875 18.9999 18.4312 18.092 19.5376C17.9258 19.7401 17.7401 19.9258 17.5375 20.092C16.4312 21 14.7874 21 11.4999 21H11C7.22876 21 5.34316 21 4.17159 19.8284C3.00003 18.6569 3 16.7712 3 13V12.5C3 9.21252 3 7.56879 3.90794 6.46244C4.07417 6.2599 4.2599 6.07417 4.46244 5.90794C5.56879 5 7.21252 5 10.5 5",
    round: true,
  },
]);

/** Canvas inspector: left and right padding, and the scrub cursor (`arrow-horizontal`). */
export const ArrowHorizontalIcon = createHugeicon("ArrowHorizontalIcon", [
  { d: "M5 9C4.39316 9.58984 2 11.1597 2 12C2 12.8403 4.39316 14.4102 5 15", round: true },
  { d: "M19 9C19.6068 9.58984 22 11.1597 22 12C22 12.8403 19.6068 14.4102 19 15", round: true },
  { d: "M2.42285 11.9795H21.868", round: true },
]);

/** Canvas inspector: top and bottom padding (`arrow-vertical`). */
export const ArrowVerticalIcon = createHugeicon("ArrowVerticalIcon", [
  { d: "M9 5C9.58984 4.39316 11.1597 2 12 2C12.8403 2 14.4102 4.39316 15 5", round: true },
  { d: "M9 19C9.58984 19.6068 11.1597 22 12 22C12.8403 22 14.4102 19.6068 15 19", round: true },
  { d: "M12 2.23145V21.769", round: true },
]);

/** Canvas page icon: Swatch (`colors`). */
export const ColorsIcon = createHugeicon("ColorsIcon", [
  {
    d: "M17.5798 9.71016C17.0765 9.57314 16.5468 9.5 16 9.5C13.4668 9.5 11.3002 11.0699 10.4202 13.2898M17.5798 9.71016C20.1271 10.4036 22 12.7331 22 15.5C22 18.8137 19.3137 21.5 16 21.5C14.4633 21.5 13.0615 20.9223 12 19.9722M17.5798 9.71016C17.851 9.02618 18 8.2805 18 7.5C18 4.18629 15.3137 1.5 12 1.5C8.68629 1.5 6 4.18629 6 7.5C6 8.2805 6.14903 9.02618 6.42018 9.71016M10.4202 13.2898C10.149 13.9738 10 14.7195 10 15.5C10 17.277 10.7725 18.8736 12 19.9722M10.4202 13.2898C8.59146 12.792 7.11029 11.451 6.42018 9.71016M6.42018 9.71016C3.87294 10.4036 2 12.7331 2 15.5C2 18.8137 4.68629 21.5 8 21.5C9.53671 21.5 10.9385 20.9223 12 19.9722",
    roundCap: true,
  },
]);

/** Canvas: open the docked canvas full size, unlike the dock's maximize (`arrow-expand-01`). */
export const ArrowExpand01Icon = createHugeicon("ArrowExpand01Icon", [
  {
    d: "M16.4999 3.26621C17.3443 3.25421 20.1408 2.67328 20.7337 3.26621C21.3266 3.85913 20.7457 6.65559 20.7337 7.5M20.5059 3.49097L13.5021 10.4961",
    round: true,
  },
  {
    d: "M3.26636 16.5001C3.25436 17.3445 2.67343 20.141 3.26636 20.7339C3.85928 21.3268 6.65574 20.7459 7.50015 20.7339M10.502 13.4976L3.49824 20.5027",
    round: true,
  },
]);

/** Canvas: return the full-size canvas to the chat's side pane (`arrow-shrink-02`). */
export const ArrowShrink02Icon = createHugeicon("ArrowShrink02Icon", [
  {
    d: "M6.50232 13.2635C7.34673 13.2515 10.1432 12.6706 10.7361 13.2635C11.329 13.8564 10.7481 16.6529 10.7361 17.4973M13.2685 6.49733C13.2565 7.34173 12.6756 10.1382 13.2685 10.7311C13.8614 11.324 16.6579 10.7431 17.5023 10.7311M20.9991 2.99902L13.6103 10.3812M10.3691 13.6237L3 21.001",
    round: true,
  },
]);

/** Generic (dynamic) tool calls in the transcript. */
export const ToolsIcon = createHugeicon("ToolsIcon", [
  { d: "M13 11L18 6" },
  { d: "M19 7L17 5L19.5 3.5L20.5 4.5L19 7Z", roundJoin: true },
  {
    d: "M4.02513 8.97487C3.01416 7.96391 2.75095 6.48836 3.23548 5.23548L4.65748 6.65748H6.65748V4.65748L5.23548 3.23548C6.48836 2.75095 7.96391 3.01416 8.97487 4.02513C9.98621 5.03647 10.2493 6.51274 9.76398 7.76593L16.2341 14.236C17.4873 13.7507 18.9635 14.0138 19.9749 15.0251C20.9858 16.0361 21.2491 17.5116 20.7645 18.7645L19.3425 17.3425L17.3425 17.3425V19.3425L18.7645 20.7645C17.5116 21.2491 16.0361 20.9858 15.0251 19.9749C14.0145 18.9643 13.7511 17.4895 14.2349 16.2369L7.76312 9.76507C6.51053 10.2489 5.03571 9.98546 4.02513 8.97487Z",
    roundJoin: true,
  },
  {
    d: "M12.203 14.5L6.59897 20.1041C6.07115 20.6319 5.2154 20.6319 4.68758 20.1041L3.89586 19.3124C3.36805 18.7846 3.36805 17.9288 3.89586 17.401L9.49994 11.7969",
    roundJoin: true,
  },
]);

/** Copy everywhere in the app (`copy-01`), mirrored so the front sheet sits top-left. */
export const Copy01MirroredIcon = createHugeicon(
  "Copy01MirroredIcon",
  [
    {
      d: "M7.5 14.5C7.5 11.2002 7.5 9.55025 8.52513 8.52513C9.55025 7.5 11.2002 7.5 14.5 7.5C17.7998 7.5 19.4497 7.5 20.4749 8.52513C21.5 9.55025 21.5 11.2002 21.5 14.5C21.5 17.7998 21.5 19.4497 20.4749 20.4749C19.4497 21.5 17.7998 21.5 14.5 21.5C11.2002 21.5 9.55025 21.5 8.52513 20.4749C7.5 19.4497 7.5 17.7998 7.5 14.5Z",
      round: true,
    },
    {
      d: "M7.5 16.5C6.10355 16.5 5.40533 16.5 4.84402 16.3036C3.83866 15.9518 3.0482 15.1613 2.69641 14.156C2.5 13.5947 2.5 12.8964 2.5 11.5V9.5C2.5 6.20017 2.5 4.55025 3.52513 3.52513C4.55025 2.5 6.20017 2.5 9.5 2.5H11.5C12.8964 2.5 13.5947 2.5 14.156 2.69641C15.1613 3.0482 15.9518 3.83866 16.3036 4.84402C16.5 5.40533 16.5 6.10355 16.5 7.5",
      round: true,
    },
  ],
  { mirror: true },
);

/** File reads in the transcript: rows and collapsed read groups (`file-01`). */
export const File01Icon = createHugeicon("File01Icon", [
  { d: "M8 7L16 7", round: true },
  { d: "M8 11L12 11", round: true },
  {
    d: "M13 21.5V21C13 18.1716 13 16.7574 13.8787 15.8787C14.7574 15 16.1716 15 19 15H19.5M20 13.3431V10C20 6.22876 20 4.34315 18.8284 3.17157C17.6569 2 15.7712 2 12 2C8.22877 2 6.34315 2 5.17157 3.17157C4 4.34314 4 6.22876 4 10L4 14.5442C4 17.7892 4 19.4117 4.88607 20.5107C5.06508 20.7327 5.26731 20.9349 5.48933 21.1139C6.58831 22 8.21082 22 11.4558 22C12.1614 22 12.5141 22 12.8372 21.886C12.9044 21.8623 12.9702 21.835 13.0345 21.8043C13.3436 21.6564 13.593 21.407 14.0919 20.9081L18.8284 16.1716C19.4065 15.5935 19.6955 15.3045 19.8478 14.9369C20 14.5694 20 14.1606 20 13.3431Z",
    round: true,
  },
]);

/** A transcript tool-call group that mixes kinds (reads, commands, searches…) (`layers-01`). */
export const Layers01Icon = createHugeicon("Layers01Icon", [
  {
    d: "M8.64298 3.14559L6.93816 3.93362C4.31272 5.14719 3 5.75397 3 6.75C3 7.74603 4.31272 8.35281 6.93817 9.56638L8.64298 10.3544C10.2952 11.1181 11.1214 11.5 12 11.5C12.8786 11.5 13.7048 11.1181 15.357 10.3544L17.0618 9.56638C19.6873 8.35281 21 7.74603 21 6.75C21 5.75397 19.6873 5.14719 17.0618 3.93362L15.357 3.14559C13.7048 2.38186 12.8786 2 12 2C11.1214 2 10.2952 2.38186 8.64298 3.14559Z",
    round: true,
  },
  {
    d: "M20.788 11.0972C20.9293 11.2959 21 11.5031 21 11.7309C21 12.7127 19.6873 13.3109 17.0618 14.5072L15.357 15.284C13.7048 16.0368 12.8786 16.4133 12 16.4133C11.1214 16.4133 10.2952 16.0368 8.64298 15.284L6.93817 14.5072C4.31272 13.3109 3 12.7127 3 11.7309C3 11.5031 3.07067 11.2959 3.212 11.0972",
    round: true,
  },
  {
    d: "M20.3767 16.2661C20.7922 16.5971 21 16.927 21 17.3176C21 18.2995 19.6873 18.8976 17.0618 20.0939L15.357 20.8707C13.7048 21.6236 12.8786 22 12 22C11.1214 22 10.2952 21.6236 8.64298 20.8707L6.93817 20.0939C4.31272 18.8976 3 18.2995 3 17.3176C3 16.927 3.20778 16.5971 3.62334 16.2661",
    round: true,
  },
]);
