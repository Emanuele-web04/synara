// FILE: linuxWindowButtonLayout.ts
// Purpose: Read the GNOME window button layout so the frameless title bar shows the
//          caption buttons the desktop asks for, on the side it asks for.
// Layer: Desktop main process
// Depends on: shared process runtime (gsettings), contracts window button layout type.

import type { DesktopWindowButton, DesktopWindowButtonLayout } from "@synara/contracts";
import { execProcessFile } from "@synara/shared/processRuntime";

const GSETTINGS_TIMEOUT_MS = 2_000;
const GSETTINGS_MAX_BUFFER_BYTES = 4 * 1024;

const KNOWN_BUTTONS: ReadonlySet<string> = new Set<DesktopWindowButton>([
  "minimize",
  "maximize",
  "close",
]);

/**
 * Parse a GNOME `button-layout` value (`left-buttons:right-buttons`, each side comma
 * separated), as printed by `gsettings get` (wrapped in single quotes) or bare.
 *
 * Tokens Synara does not draw (`appmenu`, `menu`, `icon`, `spacer`, ...) are skipped,
 * and a button listed twice keeps its first position. Returns `null` for anything that
 * is not exactly one `left:right` pair, so callers keep their default layout.
 */
export function parseGnomeButtonLayout(raw: unknown): DesktopWindowButtonLayout | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    value = value.slice(1, -1).trim();
  }
  const sides = value.split(":");
  if (sides.length !== 2) return null;

  const seen = new Set<DesktopWindowButton>();
  const parseSide = (side: string): DesktopWindowButton[] => {
    const buttons: DesktopWindowButton[] = [];
    for (const token of side.split(",")) {
      const name = token.trim();
      if (!KNOWN_BUTTONS.has(name)) continue;
      const button = name as DesktopWindowButton;
      if (seen.has(button)) continue;
      seen.add(button);
      buttons.push(button);
    }
    return buttons;
  };
  const left = parseSide(sides[0]!);
  const right = parseSide(sides[1]!);
  return { left, right };
}

/** GNOME (including Ubuntu's `ubuntu:GNOME` and Pop's `pop:GNOME`) owns `button-layout`. */
export function isGnomeDesktop(env: NodeJS.ProcessEnv): boolean {
  const desktops = env.XDG_CURRENT_DESKTOP;
  if (!desktops) return false;
  return desktops.split(":").some((desktop) => desktop.trim().toUpperCase() === "GNOME");
}

type ExecGsettings = (args: ReadonlyArray<string>) => Promise<string>;

function execGsettings(env: NodeJS.ProcessEnv): ExecGsettings {
  return (args) =>
    new Promise((resolve, reject) => {
      execProcessFile(
        "gsettings",
        args,
        {
          encoding: "utf8",
          env,
          timeout: GSETTINGS_TIMEOUT_MS,
          maxBuffer: GSETTINGS_MAX_BUFFER_BYTES,
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
}

/**
 * The desktop's window button layout on GNOME, or `null` when it cannot be read
 * (another platform or desktop, `gsettings` missing or failing, unparseable value).
 * Never throws: every failure falls back to the renderer's default layout.
 */
export async function readLinuxWindowButtonLayout(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly exec?: ExecGsettings;
}): Promise<DesktopWindowButtonLayout | null> {
  if (input.platform !== "linux" || !isGnomeDesktop(input.env)) return null;
  try {
    const exec = input.exec ?? execGsettings(input.env);
    const stdout = await exec(["get", "org.gnome.desktop.wm.preferences", "button-layout"]);
    return parseGnomeButtonLayout(stdout);
  } catch {
    return null;
  }
}
