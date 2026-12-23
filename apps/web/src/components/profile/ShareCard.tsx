import { forwardRef, type ReactNode } from "react";
import { ProviderIcon } from "~/components/ProviderIcon";
import { SynaraLogo } from "@synara/profile-ui/logo";
import { ActivityHeatmap, CARD_HEATMAP_INTENSITY_CLASSES } from "./ActivityHeatmap";
import { ProfileAvatar } from "@synara/profile-ui/avatar";
import {
  formatCompact,
  formatDays,
  formatNumber,
  formatProfileUsageBasis,
} from "./profileFormatting";
import { useTranslation } from "~/i18n";
import type { ShareCardStats } from "./profileSelectors";
import { ProfileUsageCoverage } from "./ProfileUsageCoverage";

export const SHARE_CARD_WIDTH = 860;
export const SHARE_CARD_HEIGHT = 440;

const CARD_HEATMAP_DAYS = 183;

const VALUE_CLASS = "text-2xl font-normal leading-none tracking-tight";

interface ShareCardProps {
  readonly cardStats: ShareCardStats;
  readonly initials: string;
  readonly displayName: string;
  readonly handle: string;
  readonly avatarColor: string;
  readonly avatarImage: string | null;
}

interface Tile {
  readonly key: string;
  readonly value: ReactNode;
  readonly label: string;
}

export const ShareCard = forwardRef<HTMLDivElement, ShareCardProps>(function ShareCard(
  { cardStats, initials, displayName, handle, avatarColor, avatarImage },
  ref,
) {
  const { t, formatLocale } = useTranslation();

  const tiles: Tile[] = [
    {
      key: "lifetime",
      value: <span className={VALUE_CLASS}>{formatCompact(cardStats.lifetimeTokens)}</span>,
      label: t("common:lifetimeTokens"),
    },
    {
      key: "peak",
      value: <span className={VALUE_CLASS}>{formatCompact(cardStats.peakDayTokens)}</span>,
      label: t("common:peakDay"),
    },
    {
      key: "current",
      value: <span className={VALUE_CLASS}>{formatDays(cardStats.currentStreakDays)}</span>,
      label: t("common:currentStreak"),
    },
    {
      key: "longest",
      value: <span className={VALUE_CLASS}>{formatDays(cardStats.longestStreakDays)}</span>,
      label: t("common:longestStreak"),
    },
    {
      key: "provider",
      // An explicit slate colour keeps currentColor glyphs visible on the white card in every theme.
      value: cardStats.topProvider.provider ? (
        <span className="flex items-center gap-2">
          <ProviderIcon
            provider={cardStats.topProvider.provider}
            className="size-6 shrink-0 text-slate-700"
          />
          {cardStats.topProvider.percent !== null ? (
            <span className={VALUE_CLASS}>
              {t("common:symbol", {
                value0: formatNumber(Math.round(cardStats.topProvider.percent), formatLocale),
              })}
            </span>
          ) : null}
        </span>
      ) : (
        <span className={VALUE_CLASS}>—</span>
      ),
      label: t("common:topProvider", {
        value0: formatProfileUsageBasis(cardStats.topProvider.metric ?? "tokens", formatLocale),
      }),
    },
  ];

  const heatmapCells = cardStats.heatmapCells.slice(-CARD_HEATMAP_DAYS);

  return (
    <div
      ref={ref}
      style={{ width: `${SHARE_CARD_WIDTH}px`, height: `${SHARE_CARD_HEIGHT}px` }}
      className="flex flex-col justify-center gap-7 overflow-hidden bg-white px-12 font-sans text-slate-900"
    >
      <div className="flex min-w-0 items-center justify-between gap-6">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <ProfileAvatar
            initials={initials}
            color={avatarColor}
            image={avatarImage}
            className="size-16 shrink-0 text-lg font-medium"
            textClassName="text-lg font-medium"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-2xl font-normal leading-tight tracking-tight">
              {displayName}
            </span>
            <span className="truncate text-base font-normal text-slate-400">{handle}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-slate-600">
          <SynaraLogo className="size-6 text-slate-700" />
          <span className="text-xl font-normal tracking-tight">Synara</span>
        </div>
      </div>

      <ActivityHeatmap
        cells={heatmapCells}
        cellSize={22}
        gap={4}
        radius={5}
        intensityClasses={CARD_HEATMAP_INTENSITY_CLASSES}
      />

      <div className="flex items-stretch">
        {tiles.map((tile) => (
          <div key={tile.key} className="flex flex-1 flex-col items-start gap-1">
            {tile.value}
            <span className="text-sm font-normal text-slate-400">{tile.label}</span>
          </div>
        ))}
      </div>
      <ProfileUsageCoverage
        unavailableProviders={cardStats.topProvider.unavailableProviders ?? []}
        className="text-xs leading-4 text-slate-500"
      />
    </div>
  );
});
