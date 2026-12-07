// FILE: Icon.tsx
// Purpose: The one way the SynBot kit draws icons (ported from HoloBot's packages/ui Icon.tsx):
//          Hugeicons free, stroke rounded (MIT, kit/NOTICES.md), 24x24 SVGs in ./icons, drawn in
//          the current text color.
// Layer: SynBot kit
// Exports: ICONS, IconName, IconSize, Icon

import arrowDown from "./icons/arrow-down.svg?raw";
import arrowRight from "./icons/arrow-right.svg?raw";
import check from "./icons/check.svg?raw";
import chevronDown from "./icons/chevron-down.svg?raw";
import close from "./icons/close.svg?raw";
import file from "./icons/file.svg?raw";
import loading from "./icons/loading.svg?raw";
import search from "./icons/search.svg?raw";
import settings from "./icons/settings.svg?raw";
import star from "./icons/star.svg?raw";
import stop from "./icons/stop.svg?raw";

/** Every icon the SynBot page draws, by name (the file name in `icons/`). */
export const ICONS = {
  "arrow-down": arrowDown,
  "arrow-right": arrowRight,
  check,
  "chevron-down": chevronDown,
  close,
  file,
  loading,
  search,
  settings,
  star,
  stop,
} as const;

export type IconName = keyof typeof ICONS;

/** md: buttons; sm: chips and inline text; xs: inside badges. */
export type IconSize = "md" | "sm" | "xs";

export function Icon({ name, size = "md" }: { readonly name: IconName; readonly size?: IconSize }) {
  return (
    <span
      className={`hb-icon hb-icon--${size}`}
      aria-hidden
      // Static SVG files bundled with the app, never user content.
      dangerouslySetInnerHTML={{ __html: ICONS[name] }}
    />
  );
}
