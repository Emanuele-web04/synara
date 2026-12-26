import { uiLocalizationResources } from "@synara/shared/uiLocalizationResources";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProfileAvatar } from "@synara/profile-ui/avatar";
import { APP_HEATMAP_INTENSITY_CLASSES } from "@synara/profile-ui/heatmap";
import { deriveInitials, formatCompact } from "@synara/profile-ui/formatting";
import { PROVIDER_GLYPHS, providerIconToneClassName } from "@synara/profile-ui/provider-icon";
import { SOCIAL_GLYPHS } from "@synara/profile-ui/social-icon";
import {
  SOCIAL_LINK_PLATFORMS,
  type SocialLinkPlatform,
  sanitizeSocialLinks,
  socialLinkLabel,
  socialProfileUrl,
} from "@synara/shared/socialLinks";
import { SiteFooter, SiteNav } from "../../components/chrome";
import { ProfileSection, Stat } from "../../components/ProfileCard";
import {
  DailyAreaChart,
  DailyBarChart,
  HourArc,
  type ModelShare,
  ModelShareRing,
  ProfileHeatmap,
  WeekCapsules,
} from "../../components/ProfileCharts";
import { ShareProfileButton } from "../../components/ShareProfileButton";
import { activeDayCount, buildDailySeries, tokensInYear } from "../../lib/dailySeries";
import { buildCalendarYearCells, buildHeatmapCells, weeklyTotals } from "../../lib/heatmapCells";
import snapshot from "../../lib/inputRates.json";
import { summarizeModelUsage, type ModelUsageGroup } from "../../lib/modelUsage";
import { profileAccentStyle, resolveProfileAccent } from "../../lib/profileAccent";
import { formatInputUsd, formatStreakShort, joinedAgo } from "../../lib/profileFormat";
import { fetchPublicProfile, type PublicProfile } from "../../lib/publicProfile";
import { handleFromParam } from "../../lib/handleParam";
import { profileJsonLd, profileUrl } from "../../lib/profileSeo";

const inputRates = new Map<string, number>(Object.entries(snapshot.rates));
const CHART_WINDOW_DAYS = 30;
const RING_MODELS = 3;
const LISTED_MODELS = 10;
const CONTENT_WIDTH = "max-w-[1040px]";

type Params = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const handle = handleFromParam((await params).handle);
  if (!handle) return {};
  const profile = await fetchPublicProfile(handle).catch(() => null);
  if (!profile) return {};
  const description = `${formatCompact(profile.lifetimeTokens)} tokens · ${formatCompact(profile.lifetimePrompts)} prompts on Synara`;
  return {
    title: `${profile.displayName} (@${profile.handle}) · Synara`,
    description,
    alternates: { canonical: profileUrl(profile.handle) },
    openGraph: {
      type: "profile",
      url: profileUrl(profile.handle),
      title: `${profile.displayName} (@${profile.handle})`,
      description,
    },
    twitter: { card: "summary_large_image" },
  };
}

export default async function ProfilePage({ params }: Params) {
  const handle = handleFromParam((await params).handle);
  if (!handle) notFound();
  const profile = await fetchPublicProfile(handle);
  if (!profile) notFound();

  const series = buildDailySeries(profile.heatmap, CHART_WINDOW_DAYS, profile.localToday);
  const windowTokens = series.reduce((sum, point) => sum + point.tokens, 0);
  const windowPrompts = series.reduce((sum, point) => sum + point.prompts, 0);
  const cells = buildHeatmapCells(profile.heatmap, profile.localToday);
  const weeks = weeklyTotals(cells);
  const usage = summarizeModelUsage(profile.models, inputRates);
  const groups = usage.models;
  const activeToday =
    profile.localToday !== undefined &&
    profile.heatmap.some((day) => day.day === profile.localToday && day.tokens > 0);

  return (
    <div
      className="profile-accent flex min-h-dvh flex-col"
      style={profileAccentStyle(resolveProfileAccent(profile))}
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: profileJsonLd(profile) }}
      />
      <SiteNav />
      <main
        className={`mx-auto flex w-full ${CONTENT_WIDTH} flex-1 gap-12 px-5 pb-16 pt-10 sm:px-6 sm:pt-16`}
      >
        <aside className="hidden w-[180px] shrink-0 flex-col gap-6 pt-[92px] lg:flex">
          <JoinedLine profile={profile} />
          <SocialLinkList links={profile.socialLinks} />
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-11">
          <header className="flex flex-col gap-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="relative shrink-0">
                  <ProfileAvatar
                    initials={deriveInitials(profile.displayName)}
                    color={profile.avatarColor}
                    image={profile.avatarUrl ?? null}
                    className="size-12"
                    textClassName="text-lg"
                  />
                  {activeToday ? (
                    <span
                      role="img"
                      aria-label="Active today"
                      className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-[var(--info)] ring-[3px] ring-background"
                    />
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-col">
                  <h1 className="truncate text-xl font-semibold leading-tight tracking-tight">
                    {profile.displayName}
                  </h1>
                  <p className="truncate text-[13px] text-muted-foreground">@{profile.handle}</p>
                </div>
              </div>
              <ShareProfileButton
                handle={profile.handle}
                title={`${profile.displayName} on Synara`}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 lg:hidden">
              <JoinedLine profile={profile} />
              <SocialLinkList links={profile.socialLinks} compact />
            </div>
          </header>

          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-4">
            <Stat label="Tokens" value={formatCompact(profile.lifetimeTokens)} />
            <Stat label="Prompts" value={formatCompact(profile.lifetimePrompts)} />
            <Stat label="Longest streak" value={formatStreakShort(profile.longestStreakDays)} />
            <Stat label="Current streak" value={formatStreakShort(profile.currentStreakDays)} />
          </div>

          <ActivitySection profile={profile} />
          <TopModels usage={usage} lifetimeTokens={profile.lifetimeTokens} />

          {groups.length > 0 || profile.hours.some((entry) => entry.prompts > 0) ? (
            <div className="grid grid-cols-1 gap-11 sm:grid-cols-2 sm:gap-8">
              {groups.length > 0 ? (
                <ProfileSection title="Share of tokens">
                  <ModelShareRing
                    shares={ringShares(groups)}
                    total={groups.reduce((sum, group) => sum + group.tokens, 0)}
                    modelCount={groups.length}
                  />
                </ProfileSection>
              ) : null}
              <ProfileSection title="Prompts by hour">
                <HourArc hours={profile.hours} />
              </ProfileSection>
            </div>
          ) : null}

          <ProfileSection title="Weeks">
            <span className="text-xl leading-tight tabular-nums">
              {weeks.filter((week) => week.tokens > 0).length} active weeks
            </span>
            <div className="mt-3">
              <WeekCapsules weeks={weeks} />
            </div>
          </ProfileSection>

          <ProfileSection title="Tokens" detail={`Last ${CHART_WINDOW_DAYS} days`}>
            <span className="text-xl leading-tight tabular-nums">
              {formatCompact(windowTokens)} tokens
            </span>
            <div className="mt-6">
              <DailyAreaChart points={series} />
            </div>
          </ProfileSection>

          <ProfileSection
            title="Prompts"
            detail={`Active ${activeDayCount(series)} of ${CHART_WINDOW_DAYS} days`}
          >
            <span className="text-xl leading-tight tabular-nums">
              {formatCompact(windowPrompts)} prompts
            </span>
            <div className="mt-6">
              <DailyBarChart points={series} />
            </div>
          </ProfileSection>
        </div>
      </main>
      <SiteFooter width={CONTENT_WIDTH} />
    </div>
  );
}

function JoinedLine({ profile }: { profile: PublicProfile }) {
  const joined = joinedAgo(profile.createdAt, profile.localToday);
  return joined ? <span className="text-xs text-muted-foreground">{joined}</span> : null;
}

function socialHandleLabel(platform: SocialLinkPlatform, username: string): string {
  return platform === "github" || platform === "linkedin" ? username : `@${username}`;
}

function SocialLinkList({
  links,
  compact = false,
}: {
  links: PublicProfile["socialLinks"];
  compact?: boolean;
}) {
  const usernames = sanitizeSocialLinks(links);
  const platforms = SOCIAL_LINK_PLATFORMS.filter((platform) => usernames[platform]);
  if (platforms.length === 0) return null;
  return (
    <ul className={`m-0 flex list-none p-0 ${compact ? "items-center gap-1" : "flex-col gap-2.5"}`}>
      {platforms.map((platform) => {
        const username = usernames[platform]!;
        const Glyph = SOCIAL_GLYPHS[platform];
        return (
          <li key={platform} className="min-w-0">
            <a
              href={socialProfileUrl(platform, username)}
              target="_blank"
              rel="me noopener noreferrer"
              aria-label={compact ? `${socialLinkLabel(platform)}: ${username}` : undefined}
              className={
                compact
                  ? "flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[var(--tile)] hover:text-foreground"
                  : "flex min-w-0 items-center gap-2.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
              }
            >
              <Glyph aria-hidden className="size-4 shrink-0" />
              {compact ? null : (
                <span className="truncate">{socialHandleLabel(platform, username)}</span>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function ActivitySection({ profile }: { profile: PublicProfile }) {
  const today = profile.localToday ?? new Date().toISOString().slice(0, 10);
  const year = today.slice(0, 4);
  const cells = buildCalendarYearCells(profile.heatmap, today);
  return (
    <ProfileSection
      title="Activity"
      detail={`${formatCompact(tokensInYear(profile.heatmap, year))} tokens in ${year}`}
    >
      <ProfileHeatmap cells={cells} today={today} />
      <div className="flex items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
        <span>Less</span>
        {APP_HEATMAP_INTENSITY_CLASSES.map((className) => (
          <span key={className} aria-hidden className={`size-2.5 rounded-full ${className}`} />
        ))}
        <span>More</span>
      </div>
    </ProfileSection>
  );
}

function ProviderGlyph({ provider, className }: { provider: string; className: string }) {
  const Glyph = (PROVIDER_GLYPHS as Partial<Record<string, (typeof PROVIDER_GLYPHS)["codex"]>>)[
    provider
  ];
  return Glyph ? (
    <Glyph aria-hidden className={`shrink-0 ${className} ${providerIconToneClassName(provider)}`} />
  ) : (
    <span aria-hidden className={`shrink-0 rounded-md bg-muted ${className}`} />
  );
}

function formatShare(tokens: number, total: number): string {
  const percent = (tokens / total) * 100;
  return percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`;
}

function t(key: keyof typeof uiLocalizationResources.en.common, date?: string) {
  const message = uiLocalizationResources.en.common[key];
  return date ? message.replace("{{date}}", date) : message;
}

function TopModels({
  usage,
  lifetimeTokens,
}: {
  usage: ReturnType<typeof summarizeModelUsage>;
  lifetimeTokens: number;
}) {
  const { models: groups, pricedTokens, inputUsd } = usage;
  if (groups.length === 0) return null;
  const total = Math.max(1, lifetimeTokens);
  const listed = groups.slice(0, LISTED_MODELS);
  const rest = groups.slice(LISTED_MODELS);
  const maxTokens = Math.max(1, listed[0]?.tokens ?? 0);
  const numeric = "py-2 pl-3 text-right tabular-nums sm:pl-6";
  return (
    <div className="model-usage">
      <ProfileSection
        title="Models"
        detail={
          <span className="inline-flex items-center gap-2">
            {rest.length > 0 && (
              <span>
                Top {LISTED_MODELS} of {groups.length}
              </span>
            )}
            <span
              role="radiogroup"
              aria-label={t("profileModelUsage")}
              className="inline-flex items-center rounded-full bg-muted p-0.5"
            >
              {["Tokens", "APIs"].map((label) => (
                <label className="relative cursor-pointer" key={label}>
                  <input
                    type="radio"
                    name="model-usage"
                    value={label}
                    defaultChecked={label === "Tokens"}
                    className="peer sr-only"
                  />
                  <span className="block rounded-full px-3 py-1.5 text-ui-xs peer-checked:bg-card peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-info">
                    {label === "Tokens" ? t("profileTokens") : t("profileApis")}
                  </span>
                </label>
              ))}
            </span>
          </span>
        }
      >
        <table className="w-full table-fixed border-collapse text-ui">
          <thead className="text-ui-xs text-muted-foreground">
            <tr>
              <th scope="col" className="w-6 pb-1.5 text-left font-normal">
                <span className="sr-only">Rank</span>
              </th>
              <th scope="col" className="pb-1.5 text-left font-normal">
                Model
              </th>
              <th scope="col" className="w-12 pb-1.5 text-right font-normal sm:w-52">
                <span className="token-metric">{t("profileShare")}</span>
                <span className="api-metric whitespace-nowrap">{t("profileTokenPercent")}</span>
              </th>
              <th scope="col" className="w-12 pb-1.5 text-right font-normal sm:w-24">
                Turns
              </th>
              <th scope="col" className="w-[60px] pb-1.5 text-right font-normal sm:w-24">
                <span className="token-metric">{t("profileTokens")}</span>
                <span className="api-metric whitespace-nowrap">{t("profileApiValue")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {listed.map((group, index) => (
              <tr
                key={`${group.provider}/${group.model}`}
                className="border-t border-[var(--hairline)]"
              >
                <td className="py-2 text-ui-xs tabular-nums text-muted-foreground">{index + 1}</td>
                <th scope="row" className="py-2 text-left font-normal">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <ProviderGlyph provider={group.provider} className="size-4" />
                    <span className="truncate" title={group.displayName}>
                      {group.displayName}
                    </span>
                  </span>
                </th>
                <td className="py-2 pl-3 sm:pl-6">
                  <span className="flex items-center justify-end gap-3">
                    <span
                      aria-hidden
                      className="hidden h-1.5 flex-1 overflow-hidden rounded-full bg-muted sm:block"
                    >
                      <span
                        className="block h-full min-w-1.5 rounded-full bg-[var(--info)]"
                        style={{ width: `${(group.tokens / maxTokens) * 100}%` }}
                      />
                    </span>
                    <span className="w-9 text-right tabular-nums text-muted-foreground">
                      {formatShare(group.tokens, total)}
                    </span>
                  </span>
                </td>
                <td className={`${numeric} text-muted-foreground`}>{formatCompact(group.turns)}</td>
                <td className={numeric}>
                  <span className="token-metric">{formatCompact(group.tokens)}</span>
                  <span className="api-metric" title={formatInputUsd(group.inputUsd)}>
                    {formatInputUsd(group.inputUsd, true)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="api-metric">
          {pricedTokens > 0 && (
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 text-ui">
              <span>
                {pricedTokens < lifetimeTokens ? t("profilePricedOnly") : t("profileLifetimeValue")}
              </span>
              <strong className="tabular-nums">{formatInputUsd(inputUsd)}</strong>
            </div>
          )}
          <p className="text-ui-xs text-muted-foreground">
            {pricedTokens === 0 ? (
              t("profileNoRates")
            ) : (
              <>
                {t("profileInputRates", snapshot.asOf)}{" "}
                {pricedTokens < lifetimeTokens && t("profilePartialRates")}
              </>
            )}
          </p>
        </div>
      </ProfileSection>
    </div>
  );
}

function ringShares(groups: readonly ModelUsageGroup[]): ModelShare[] {
  const named: ModelShare[] = groups.slice(0, RING_MODELS).map((group) => ({
    key: `${group.provider}/${group.model}`,
    label: group.displayName,
    tokens: group.tokens,
  }));
  const restTokens = groups.slice(RING_MODELS).reduce((sum, group) => sum + group.tokens, 0);
  return restTokens > 0
    ? [...named, { key: "rest", label: "Other models", tokens: restTokens, rest: true }]
    : named;
}
