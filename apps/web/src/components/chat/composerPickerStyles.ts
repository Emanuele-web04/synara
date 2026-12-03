// FILE: composerPickerStyles.ts
// Purpose: Shared tokens for picker open panels (shell, options, radius) and composer chrome.
// Layer: UI styling helper
// Exports: surface/option/radius tokens; open panels via ComposerPickerMenuPopup / ComposerPickerSelectPopup

import { FLOATING_OVERLAY_SURFACE_CLASS_NAME } from "~/surfaceStyles";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";

export { COMPOSER_PICKER_SIZE, type ComposerPickerSize } from "./composerPickerSize";

/** Soft, dispersed outer shadow for the composer input shell and floating pickers. */
export const COMPOSER_SURFACE_SHADOW_CLASS_NAME =
  "shadow-[0_4px_18px_-6px_color-mix(in_srgb,var(--foreground)_7%,transparent)] dark:shadow-[0_6px_24px_-10px_rgba(0,0,0,0.30)]";

// Uses the UI-sm token so picker labels sit slightly below the editor text size.
// The sm: override is required to beat the Button component's base responsive text classes.
export const COMPOSER_PICKER_TRIGGER_TEXT_CLASS_NAME =
  "text-ui-sm text-muted-foreground sm:text-ui-sm font-normal hover:text-[var(--color-text-foreground)] data-pressed:text-[var(--color-text-foreground)]";

/**
 * Compact pill trigger for the composer-footer toolbar pickers (environment + branch).
 * Matches `PickerTriggerButton` sizing (ui-sm label) so the project / environment / branch
 * row in the empty-state footer reads as one set. Pair with a `size-3.5` leading icon and no
 * chevron so the triggers stay on identical icon sizes.
 * Capsule radius and one hover fill for every composer chip and the footer model trigger:
 * the resting fill of the + and mic circles (also overrides button variants' own hovers).
 */
export const COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME =
  "rounded-full transition-colors hover:bg-[var(--color-background-button-secondary)] [:hover,[data-pressed]]:bg-[var(--color-background-button-secondary)] data-pressed:bg-[var(--color-background-button-secondary)]";

export const COMPOSER_FOLDER_PICKER_CAPSULE_HOVER_CLASS_NAME = `${COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME} group-hover/project-picker-trigger:bg-[var(--color-background-button-secondary)]`;

/** Primary-text variant of the picker trigger typography for the composer toolbar tray
 *  (project chip, environment, branch, temporary): these read as the thread's headline
 *  context, so they sit on the primary foreground rather than the secondary picker tone. */
export const COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME =
  "text-ui-sm text-[var(--color-text-foreground)] sm:text-ui-sm font-normal";

export const COMPOSER_TOOLBAR_PICKER_TRIGGER_CLASS_NAME = `inline-flex cursor-pointer items-center gap-1.5 px-2 py-1 ${COMPOSER_TOOLBAR_CAPSULE_HOVER_CLASS_NAME} ${COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME}`;

/** `PickerTriggerButton` override for the chips in the tray above an empty composer
 *  (computer, project / folder): primary text and the same capsule hover. */
export const COMPOSER_TOOLBAR_CHIP_TRIGGER_CLASS_NAME = `h-8 px-2 py-1 sm:h-7 sm:px-2.5 ${COMPOSER_FOLDER_PICKER_CAPSULE_HOVER_CLASS_NAME} ${COMPOSER_TOOLBAR_TRIGGER_TEXT_CLASS_NAME}`;

/** Caps model-provider submenu height; pairs with the list scroll class below. */
export const COMPOSER_PICKER_MODEL_SUBMENU_HEIGHT_CLASS_NAME =
  "[--available-height:min(20rem,55vh)]";

/** Sticky search header inside frosted composer picker submenus. */
export const COMPOSER_PICKER_SEARCH_HEADER_CLASS_NAME =
  "sticky z-20 shrink-0 border-b border-[color:color-mix(in_srgb,var(--foreground)_6%,transparent)] bg-transparent px-1.5 pb-1.5 pt-1";

/** Search field styling inside composer picker submenus. */
export const COMPOSER_PICKER_SEARCH_INPUT_CLASS_NAME =
  "rounded-lg border-[color:color-mix(in_srgb,var(--foreground)_8%,transparent)] bg-[color-mix(in_srgb,white_92%,transparent)] shadow-none before:hidden has-focus-visible:border-[color:color-mix(in_srgb,var(--foreground)_14%,transparent)] has-focus-visible:ring-0 [&_input]:font-sans [&_input]:placeholder:text-[var(--color-text-foreground-tertiary)]";

/** Scrollable model list body inside searchable provider submenus. */
export const COMPOSER_PICKER_MODEL_LIST_MAX_HEIGHT_CLASS_NAME =
  "max-h-[min(var(--available-height,20rem),20rem)]";

/** Scroll chrome for long model-provider lists. */
export const COMPOSER_PICKER_MODEL_LIST_SCROLL_CLASS_NAME = "composer-picker-scroll";

/** Corner radius for picker panel chrome and panel-level surfaces. */
export const COMPOSER_PICKER_RADIUS_CLASS_NAME = "rounded-[0.875rem]";

/** Tighter corner radius for option rows / selection pills inside picker panels. */
export const COMPOSER_PICKER_OPTION_RADIUS_CLASS_NAME = "rounded-[0.625rem]";

/** Collapsible section headers inside model provider lists. */
export const COMPOSER_PICKER_MODEL_GROUP_HEADER_CLASS_NAME = `grid w-full grid-cols-[0.75rem_minmax(0,1fr)_2.5rem] items-center gap-x-1.5 ${COMPOSER_PICKER_RADIUS_CLASS_NAME} px-2 py-1 text-left text-ui-xs font-medium text-[var(--color-text-foreground-tertiary)] outline-none transition-colors hover:bg-[color-mix(in_srgb,var(--foreground)_4%,transparent)] focus-visible:ring-0`;

/** Indents model row labels under collapsible group headers. */
export const COMPOSER_PICKER_MODEL_ROW_LABEL_INDENT_CLASS_NAME = "pl-[1.125rem]";

/** Muted accent text for effort labels and empty-landing folder names.
 *  Aliases the shared quiet-label tone so the picker and the transcript tool rows
 *  can never drift onto two different grays. */
export const COMPOSER_MUTED_ACCENT_TEXT_CLASS_NAME = MUTED_LABEL_TEXT_CLASS_NAME;

// NOTE: Composer picker section headers (Effort, Thinking, Mode, …) now render
// through the shared `MenuGroupLabel` primitive (../ui/menu) so they stay in
// sync with dropdown group labels like "Git actions". Picker padding is still
// tuned via the `--picker-section-py` token on `[data-slot="menu-label"]`.

export const COMPOSER_MAX_WIDTH_CLASS_NAME = "max-w-[var(--app-chat-max-width,46rem)]";
/** Main chat column background — the theme Background setting exactly, or clear when the
 *  whole window is translucent (see `.app-content-surface` in index.css). */
export const CHAT_BACKGROUND_CLASS_NAME = "app-content-surface";

/**
 * The tint over a surface while a file it takes is dragged over it (the chat's composer drop,
 * the canvas's image drop): an absolutely placed layer that fades in by opacity.
 */
export const FILE_DROP_HIGHLIGHT_CLASS_NAME =
  "pointer-events-none absolute inset-0 transition-opacity duration-150 bg-info/8 ring-1 ring-inset ring-info/30";

/** Turns the main content column into a distinct, opaque surface over the
 *  (optionally translucent) sidebar instead of sharing one continuous material with it.
 *  - The square 1px seam divider and depth shadow live in `index.css` and are visible
 *    only while the sidebar is expanded.
 *  - The `SidebarRail` (`placement="content-seam"`, z-[25]) remains only the resize
 *    hit-area and intensifies that same divider on hover via `:has()` — never put a seam
 *    border on the sidebar or draw a second divider/shadow line on the rail.
 *  - `data-sidebar-side` on `SidebarProvider` picks left vs right seam geometry.
 *  - `relative z-[15]` stacks the card above the sidebar shell but below the content-seam
 *    rail (`z-[25]`), so on collapse the sidebar slides *under* the card (the
 *    movement goes "over") rather than the card shifting sideways with it.
 *  - `overflow-hidden` keeps route content inside the shared surface.
 *
 *  Apply this to the OPAQUE content surface (e.g. the chat wrapper, or a
 *  SidebarInset `surfaceClassName`) — never to a transparent, full-width
 *  `SidebarInset` shell, or its raised z-index would cover and block the sidebar. */
export const CHAT_CONTENT_CARD_CLASS_NAME = "chat-content-card relative z-[15] overflow-hidden";

/** Opaque chat surface that floats as a card over the sidebar: column background + card chrome.
 *  Apply to the element that should read as the raised card (the chat content wrapper, or a
 *  SidebarInset `surfaceClassName`). Routes with their own background (e.g. settings) combine
 *  `CHAT_CONTENT_CARD_CLASS_NAME` with their own background token instead. */
export const CHAT_MAIN_CONTENT_SURFACE_CLASS_NAME = `${CHAT_BACKGROUND_CLASS_NAME} ${CHAT_CONTENT_CARD_CLASS_NAME}`;

/** Clipped full-height inset shell for routes that already own an outer card wrapper.
 *  Default RouteInsetSurface card routes use an unclipped inset so seam shadows can bleed. */
export const CHAT_ROUTE_INSET_SHELL_CLASS_NAME =
  "h-dvh min-h-0 overflow-hidden overscroll-y-none text-foreground";

/** Outer viewport shell for the split/single thread content wrapper that carries the card. */
export const CHAT_MAIN_VIEWPORT_SHELL_CLASS_NAME =
  "flex h-dvh min-h-0 min-w-0 flex-1 overflow-hidden";

/** Horizontal padding shared by the transcript and composer columns. */
export const CHAT_COLUMN_GUTTER_CLASS_NAME =
  "px-[var(--app-density-chat-gutter-x,0.75rem)] sm:px-[var(--app-density-chat-gutter-x-lg,1.25rem)]";
/** Centers the chat column and applies the shared max width. */
export const CHAT_COLUMN_FRAME_CLASS_NAME = `mx-auto w-full min-w-0 ${COMPOSER_MAX_WIDTH_CLASS_NAME}`;

/** Max width for the composer shell only; outer wrappers stay full width for shadow bleed. */
export const COMPOSER_COLUMN_FRAME_CLASS_NAME = CHAT_COLUMN_FRAME_CLASS_NAME;

/**
 * Frame for rows stacked above the composer (queued steer/queue rows; other activity
 * floats as capsules, see ComposerCapsule). Sits at `w-14/15` and is centered (`mx-auto`)
 * so the stack reads as an inset rail above the full-width composer input.
 *
 * Prefer ComposerStackedPanel inside ComposerColumnFrame instead of using this
 * token directly so chrome and attached-radius behavior stay centralized.
 */
export const COMPOSER_STACKED_HEADER_FRAME_CLASS_NAME = "mx-auto -mb-px w-14/15 min-w-0";

/** Shell around the composer surface. Deliberately has NO background: the composer
 *  floats over the scrolling transcript (see `composerOverlay.ts`) and its frosted
 *  material is meant to reveal and blur the content passing behind it — an opaque
 *  backing here would be the only thing its `backdrop-filter` ever sampled.
 *  `relative z-[1]` keeps the full input outline above the inset stacked rail
 *  (`-mb-px`), so the top border is never covered by the queued follow-up chrome. */
export const COMPOSER_INPUT_SHELL_CLASS_NAME =
  "group relative z-[1] chat-composer-shell squircle transition-colors duration-200";

/** The one border for raised chrome floating over the transcript: composer shell and
 *  its attached banners, the Environment panel, kanban cards. Light and dark values
 *  live on `--surface-border` in `index.css`, behind the shared
 *  `--surface-border-strength` knob, so these surfaces can never drift apart. */
export const RAISED_SURFACE_BORDER_CLASS_NAME = "border-[color:var(--surface-border)]";

/** Shared border for panels stacked above the composer (the queued follow-up rail). */
export const COMPOSER_STACKED_SURFACE_BORDER_CLASS_NAME =
  "border-[color:var(--composer-stacked-border)]";

/** Border + shadow chrome for raised opaque surfaces (kanban cards): a real border
 *  follows squircle/corner-shape geometry more evenly than an outer ring (box-shadow).
 *  Dark mode drops the border and leans on the shadow for separation. */
export const RAISED_SURFACE_CHROME_CLASS_NAME = `border ${RAISED_SURFACE_BORDER_CLASS_NAME} ${COMPOSER_SURFACE_SHADOW_CLASS_NAME} dark:border-0`;

/** Composer input shell. Like RAISED_SURFACE_CHROME but keeps a visible border in
 *  dark mode (via `--surface-border`) instead of dropping to shadow-only separation. */
export const COMPOSER_INPUT_SURFACE_CLASS_NAME = `chat-composer-surface squircle border ${RAISED_SURFACE_BORDER_CLASS_NAME} ${COMPOSER_SURFACE_SHADOW_CLASS_NAME} transition-colors duration-200`;

/** Shell for floating menus, pickers, and popovers: the shared overlay fill over a backdrop
 *  blur. FLOATING_OVERLAY_SURFACE_CLASS_NAME hands the fill to index.css and, on a translucent
 *  window where the blur cannot hide what sits behind the popup, marks it for the cutout. */
export const APP_TRANSLUCENT_POPUP_SURFACE_BASE_CLASS_NAME = `${FLOATING_OVERLAY_SURFACE_CLASS_NAME} relative overflow-hidden border border-border bg-popover/70 text-popover-foreground before:pointer-events-none before:absolute before:inset-0 before:-z-1 before:rounded-[inherit] before:backdrop-blur-2xl before:backdrop-saturate-150`;

/** Default floating popup shell (dropdown menus, selects, popovers). */
export const APP_TRANSLUCENT_POPUP_SURFACE_CLASS_NAME = `${APP_TRANSLUCENT_POPUP_SURFACE_BASE_CLASS_NAME} rounded-2xl shadow-xl`;

/**
 * Frosted surface chrome shared by every plain tooltip (default TooltipPopup) and
 * the sidebar hover cards: the translucent shell at the tooltip's tighter
 * `rounded-lg` radius with a lifted shadow. The sidebar hover cards extend this
 * with their fixed width, so a plain tooltip, the thread card, and the project
 * card all read as one surface and can never drift apart. Composer-attached
 * picker tooltips deliberately stay on the picker chrome instead (see
 * COMPOSER_PICKER_TOOLTIP_SURFACE_CLASS_NAME) so they match the menus they open.
 */
export const APP_TOOLTIP_SURFACE_CLASS_NAME = `${APP_TRANSLUCENT_POPUP_SURFACE_BASE_CLASS_NAME} rounded-lg shadow-xl`;

/** Shared border, radius, and shadow for composer-attached popup panels. */
export const COMPOSER_PICKER_MENU_SURFACE_CHROME_CLASS_NAME = `border border-border ${COMPOSER_PICKER_RADIUS_CLASS_NAME} ${COMPOSER_SURFACE_SHADOW_CLASS_NAME}`;

/** Visual shell for composer picker dropdown panels (menus attached to the composer). */
export const COMPOSER_PICKER_MENU_SURFACE_CLASS_NAME = `${APP_TRANSLUCENT_POPUP_SURFACE_BASE_CLASS_NAME} ${COMPOSER_PICKER_MENU_SURFACE_CHROME_CLASS_NAME}`;

/** Scrollable list body inside open picker panels. */
export const COMPOSER_PICKER_MENU_POPUP_BODY_CLASS_NAME = `relative z-1 w-full min-w-0 overflow-y-auto overscroll-contain ${COMPOSER_PICKER_MODEL_LIST_SCROLL_CLASS_NAME}`;

/** Viewport wrapper for anchored select popups (width follows trigger). */
export const COMPOSER_PICKER_MENU_POPUP_VIEWPORT_CLASS_NAME =
  "relative min-w-(--anchor-width) max-h-[min(var(--available-height),28rem)]";

/** Fill a picker menu option takes while highlighted (pointer or keyboard). Also lights the
 *  hovered level in the composer effort ladder, so both read as the same hover. */
export const COMPOSER_PICKER_MENU_OPTION_HIGHLIGHT_CLASS_NAME =
  "data-highlighted:bg-[var(--color-background-button-secondary-hover)] data-highlighted:text-[var(--color-text-foreground)]";

/** Option row shared by composer menus and composer-surface select popups. Sizing via picker size CSS vars.
 *  Leading-icon rules are declared for both `<svg>` (Tabler/Lucide) and the Central
 *  icon `<span data-slot=central-icon>` so a masked Central glyph (e.g. the Skill cube
 *  or Plugin puzzle icon) lines up and dims exactly like the SVG icons
 *  instead of sitting brighter and 2px out of alignment. */
export const COMPOSER_PICKER_MENU_OPTION_CLASS_NAME = `[&>svg,&>[data-slot=central-icon]]:-mx-0.5 flex cursor-default select-none items-center ${COMPOSER_PICKER_OPTION_RADIUS_CLASS_NAME} text-ui text-[var(--color-text-foreground)] outline-none data-disabled:pointer-events-none ${COMPOSER_PICKER_MENU_OPTION_HIGHLIGHT_CLASS_NAME} data-disabled:opacity-64 [&>svg:not([class*='opacity-']),&>[data-slot=central-icon]:not([class*='opacity-'])]:opacity-80 [&>svg,&>[data-slot=central-icon]]:pointer-events-none [&>svg,&>[data-slot=central-icon]]:shrink-0`;

/** Leading glyph of a menu option: one size for every icon in these popups. */
export const MENU_ICON_CLASS_NAME = "size-3.5 shrink-0";

/** Same as menu options, adapted for select item grid layout. */
export const COMPOSER_PICKER_SELECT_OPTION_CLASS_NAME = `${COMPOSER_PICKER_MENU_OPTION_CLASS_NAME} grid in-data-[side=none]:min-w-[calc(var(--anchor-width)+1.25rem)]`;

/** Same chrome as picker menus, for composer-attached tooltips. */
export const COMPOSER_PICKER_TOOLTIP_SURFACE_CLASS_NAME = `${COMPOSER_PICKER_MENU_SURFACE_CLASS_NAME} font-normal text-[var(--color-text-foreground)]`;

/** Opaque floating panel for the slash/mention command menu, the + panel and the @local
 *  browser. A solid fill in every window mode: the menu floats over the live transcript,
 *  above the edge where it dissolves, so the composer's glass (sheer and unblurred on a
 *  whole-window glass shell) would leave the transcript text readable through the rows. */
export const COMPOSER_COMMAND_MENU_SURFACE_CLASS_NAME = `relative overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground ${COMPOSER_SURFACE_SHADOW_CLASS_NAME}`;

/** Environment panel card. Opaque for the same reason as the command menu (it overlays the
 *  transcript), except on a whole-window glass shell, where it takes the shared raised
 *  tint (see `.app-glass-raised` in index.css).
 *  Docks alongside the composer, so it carries the shared raised-chrome border rather
 *  than plain `border-border`: the two cards sit side by side and must read as one weight. */
export const ENVIRONMENT_PANEL_SURFACE_CLASS_NAME = `relative overflow-hidden rounded-2xl border ${RAISED_SURFACE_BORDER_CLASS_NAME} chat-raised-panel-surface text-popover-foreground ${COMPOSER_SURFACE_SHADOW_CLASS_NAME}`;

/** Top-right overlay host shared by the right-side surface panels (Environment, Group,
 *  Library). Clip horizontal slide overflow so a caller enabling vertical scrolling cannot
 *  expose a horizontal scrollbar for the offscreen, closed card. Panels that stack extra
 *  chrome (Environment's bottom rail) extend it. */
export const ENVIRONMENT_PANEL_OVERLAY_WRAPPER_CLASS_NAME =
  "pointer-events-none absolute inset-y-0 right-0 z-20 flex max-w-full flex-col overflow-x-clip p-3";

/** Slide + inset timing matched to shared disclosure motion (220ms). */
export const ENVIRONMENT_PANEL_MOTION_CLASS =
  "transition-[translate,opacity] duration-220 ease-out motion-reduce:transition-none";

/** Transcript/composer right inset when the docked Environment card opens. */
export const ENVIRONMENT_CONTENT_INSET_MOTION_CLASS =
  "transition-[padding-right] duration-220 ease-out motion-reduce:transition-none";

/** Anchors the command menu above the composer editor without shifting layout. */
export const COMPOSER_COMMAND_MENU_FLOATING_WRAPPER_CLASS_NAME =
  "pointer-events-auto absolute inset-x-0 bottom-full z-20 mb-2 overflow-visible px-1 pt-2";

/** Inline command menu slot for compact composers rendered near the top of a scrollable dialog. */
export const COMPOSER_COMMAND_MENU_INLINE_WRAPPER_CLASS_NAME =
  "pointer-events-auto relative z-20 mb-2 overflow-visible px-1";

/** Default command menu row — transparent until hover or keyboard highlight.
 *  Highlight tints the surface darker (button-secondary), matching every other
 *  composer picker. The `elevated-secondary-opaque` token lightens toward white,
 *  which is invisible on the near-white popover surface, so it is not used here.
 *  `rounded-xl` keeps the row concentric with the `rounded-2xl` surface behind the
 *  list's 0.25rem padding. */
export const COMPOSER_COMMAND_MENU_ITEM_CLASS_NAME =
  "flex cursor-pointer select-none items-center gap-2 rounded-xl px-2 py-1 transition-colors hover:bg-[var(--color-background-button-secondary-hover)] data-highlighted:bg-[var(--color-background-button-secondary-hover)]";

/** Active command menu row — keyboard-selected pill fill. */
export const COMPOSER_COMMAND_MENU_ITEM_ACTIVE_CLASS_NAME =
  "bg-[var(--color-background-button-secondary)] text-[var(--color-text-foreground)]";

export const COMPOSER_INPUT_SURFACE_BANNER_CLASS_NAME = `chat-composer-surface-banner squircle border-b ${RAISED_SURFACE_BORDER_CLASS_NAME} bg-[var(--color-background-elevated-secondary)]`;

/** Compact bordered action pill for inline composer chrome (Review changes, hint
 *  actions). One token so every trailing action in a composer strip reads alike. */
export const COMPOSER_INLINE_ACTION_PILL_CLASS_NAME =
  "shrink-0 rounded-md border border-[color:var(--color-border-light)] px-2.5 py-0.5 text-foreground transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export const RUNTIME_FULL_ACCESS_ACCENT_CLASS_NAME =
  "text-[var(--runtime-full-access-accent)] hover:opacity-85";

/** Minimum composer editor height — two lines at the element's line-height.
 *  `leading-relaxed` (1.625) keeps the input in step with the transcript/bubble leading. */
export const COMPOSER_EDITOR_LINE_HEIGHT_CLASS_NAME = "leading-relaxed";
export const COMPOSER_EDITOR_TEXT_CLASS_NAME = "text-chat";
/** Font, size, and leading shared by the composer editor and its placeholder so the
 *  placeholder always aligns with typed text. Keep both surfaces on this one token. */
export const COMPOSER_EDITOR_TYPOGRAPHY_CLASS_NAME = `font-system-ui ${COMPOSER_EDITOR_TEXT_CLASS_NAME} ${COMPOSER_EDITOR_LINE_HEIGHT_CLASS_NAME}`;
/** Muted empty-state copy for the composer prompt editor.
 *  Deliberately fainter than MUTED_LABEL_TEXT_CLASS_NAME and NOT aliased to it: a
 *  placeholder sits in the exact position typed text will occupy, so at the label
 *  tone it stops reading as an empty field and starts reading as content already
 *  in the input. The quiet-label token is for chrome that sits *next to* text. */
export const COMPOSER_PLACEHOLDER_TEXT_CLASS_NAME = "text-[var(--color-text-foreground-tertiary)]";
export const COMPOSER_EDITOR_MIN_HEIGHT_CLASS_NAME =
  "min-h-[var(--app-density-composer-editor-min-height,2lh)]";
/** Lexical wraps lines in `<p>` nodes; reset default margins so text sits flush above the footer. */
export const COMPOSER_EDITOR_CONTENT_RESET_CLASS_NAME = "[&_p]:m-0";
/** Shared padding around the composer prompt editor. */
export const COMPOSER_EDITOR_PADDING_CLASS_NAME = [
  "relative",
  "pl-[var(--app-density-composer-editor-padding-x,0.75rem)]",
  "pr-[var(--app-density-composer-editor-padding-x-end,0.875rem)]",
  "pt-[var(--app-density-composer-editor-padding-top,0.75rem)]",
  "pb-[var(--app-density-composer-editor-padding-bottom,0.5rem)]",
].join(" ");
/** One diameter for every circle action in the composer (+, mic, send, stop), so the set
 *  can never drift apart in size. */
export const COMPOSER_ACTION_CIRCLE_CLASS_NAME = "size-7 shrink-0 rounded-full sm:size-7";

/** Single-row composer surface: + | editor | mic, send on one grid row (the footer's
 *  clusters join it through `display: contents`). */
export const COMPOSER_SINGLE_ROW_SURFACE_CLASS_NAME =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 p-1.5";
/** Editor cell of the single-row composer. Not `relative`, so the command menu anchors to
 *  the full-width surface instead of this cell. */
export const COMPOSER_SINGLE_ROW_EDITOR_CLASS_NAME = "col-start-2 row-start-1 min-w-0 px-1.5 py-1";
/** Bottom bar row — flush to the composer shell edges. */
export const COMPOSER_FOOTER_ROW_CLASS_NAME = [
  "flex items-center justify-between",
  "pl-[var(--app-density-composer-footer-padding,0.375rem)]",
  "pr-[var(--app-density-composer-footer-padding-end,0.5rem)]",
  "pb-[var(--app-density-composer-footer-padding,0.375rem)]",
].join(" ");
