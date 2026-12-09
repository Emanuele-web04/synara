import type { SynaraPackagedDesktopFlavor } from "@synara/shared/desktopIdentity";

export const BRAND_ASSET_PATHS = {
  productionMacIconPng: "assets/prod/black-macos-1024.png",
  // Icon Composer source for the macOS 26 bundle icon. Only a layered ".icon"
  // asset gets the Liquid Glass material; a flat ICNS/PNG never does. Stable
  // ships the dark artwork here; the light source is kept in Synara-Light.icon.
  productionMacIconComposer: "assets/prod/Synara.icon",
  // White pre-rounded artwork for the runtime "Light" dock icon.
  productionMacLegacyIconPng: "assets/prod/black-macos-legacy-1024.png",
  // Dark ICNS bundle icon: what Finder, Notification Center and macOS before 26 show.
  productionMacBundleLegacyIconPng: "assets/prod/dark-macos-legacy-1024.png",
  productionLinuxIconPng: "assets/prod/black-universal-1024.png",
  productionWindowsIconIco: "assets/prod/synara-black-windows.ico",
  productionWebFaviconIco: "assets/prod/synara-black-web-favicon.ico",
  productionWebFavicon16Png: "assets/prod/synara-black-web-favicon-16x16.png",
  productionWebFavicon32Png: "assets/prod/synara-black-web-favicon-32x32.png",
  productionWebAppleTouchIconPng: "assets/prod/synara-black-web-apple-touch-180.png",
  developmentWindowsIconIco: "assets/dev/blueprint-windows.ico",
  developmentWebFaviconIco: "assets/dev/blueprint-web-favicon.ico",
  developmentWebFavicon16Png: "assets/dev/blueprint-web-favicon-16x16.png",
  developmentWebFavicon32Png: "assets/dev/blueprint-web-favicon-32x32.png",
  developmentWebAppleTouchIconPng: "assets/dev/blueprint-web-apple-touch-180.png",
} as const;

export type DesktopBuildFlavor = SynaraPackagedDesktopFlavor;

export interface DesktopIconAssetPaths {
  readonly macIconPng: string;
  readonly macIconComposer: string;
  readonly macLegacyIconPng: string;
  /** ICNS bundle icon source. */
  readonly macBundleLegacyIconPng: string;
  readonly linuxIconPng: string;
  readonly windowsIconIco: string;
}

/** Every packaged flavor ships the production brand artwork. */
export function desktopIconAssetPaths(_flavor: DesktopBuildFlavor): DesktopIconAssetPaths {
  return {
    macIconPng: BRAND_ASSET_PATHS.productionMacIconPng,
    macIconComposer: BRAND_ASSET_PATHS.productionMacIconComposer,
    macLegacyIconPng: BRAND_ASSET_PATHS.productionMacLegacyIconPng,
    macBundleLegacyIconPng: BRAND_ASSET_PATHS.productionMacBundleLegacyIconPng,
    linuxIconPng: BRAND_ASSET_PATHS.productionLinuxIconPng,
    windowsIconIco: BRAND_ASSET_PATHS.productionWindowsIconIco,
  };
}

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

export const DEVELOPMENT_ICON_OVERRIDES: ReadonlyArray<IconOverride> = [
  {
    sourceRelativePath: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    targetRelativePath: "dist/client/favicon.ico",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    targetRelativePath: "dist/client/favicon-16x16.png",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    targetRelativePath: "dist/client/favicon-32x32.png",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    targetRelativePath: "dist/client/apple-touch-icon.png",
  },
];

export const PUBLISH_ICON_OVERRIDES: ReadonlyArray<IconOverride> = [
  {
    sourceRelativePath: BRAND_ASSET_PATHS.productionWebFaviconIco,
    targetRelativePath: "dist/client/favicon.ico",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    targetRelativePath: "dist/client/favicon-16x16.png",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    targetRelativePath: "dist/client/favicon-32x32.png",
  },
  {
    sourceRelativePath: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    targetRelativePath: "dist/client/apple-touch-icon.png",
  },
];
