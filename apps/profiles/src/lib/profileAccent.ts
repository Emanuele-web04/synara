import type { CSSProperties } from "react";
import type { PublicProfile } from "./publicProfile";

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export type ProfileAccent = { light: string; dark: string } | null;

export function resolveProfileAccent(
  profile: Pick<PublicProfile, "themeAccent" | "avatarColor" | "accentColor">,
): ProfileAccent {
  if (profile.accentColor && HEX_COLOR.test(profile.accentColor)) {
    return { light: profile.accentColor, dark: profile.accentColor };
  }
  const theme = profile.themeAccent;
  if (theme && HEX_COLOR.test(theme.light) && HEX_COLOR.test(theme.dark)) {
    return { light: theme.light, dark: theme.dark };
  }
  if (HEX_COLOR.test(profile.avatarColor)) {
    return { light: profile.avatarColor, dark: profile.avatarColor };
  }
  return null;
}

export function profileAccentStyle(accent: ProfileAccent): CSSProperties {
  if (!accent) return {};
  return {
    "--profile-accent-light": accent.light,
    "--profile-accent-dark": accent.dark,
  } as CSSProperties;
}
