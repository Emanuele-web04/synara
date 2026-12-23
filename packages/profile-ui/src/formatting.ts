import type { ProviderGlyphKey as ProviderKind } from "./providerIcon";

function validLocale(locale: string | undefined): string | undefined {
  if (!locale) return undefined;
  try {
    return Intl.getCanonicalLocales(locale)[0];
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

export function formatCompact(value: number | null | undefined, locale?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `${trimZero(value / 1_000_000_000, locale)}bn`;
  }
  if (abs >= 1_000_000) {
    return `${trimZero(value / 1_000_000, locale)}m`;
  }
  if (abs >= 1_000) {
    return `${trimZero(value / 1_000, locale)}k`;
  }
  return `${Math.round(value)}`;
}

function trimZero(value: number, locale: string | undefined): string {
  const rounded = Math.round(value * 10) / 10;
  return new Intl.NumberFormat(validLocale(locale), {
    maximumFractionDigits: 1,
    useGrouping: false,
  }).format(rounded);
}

export function formatNumber(value: number | null | undefined, locale?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return new Intl.NumberFormat(validLocale(locale), { maximumFractionDigits: 0 }).format(value);
}

export function formatDays(value: number, locale?: string): string {
  return `${formatNumber(value, locale)} ${value === 1 ? "day" : "days"}`;
}

export function toDisplayName(basename: string): string {
  const cleaned = basename
    .replace(/[._-]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (!cleaned) {
    return "Synara";
  }
  return cleaned
    .split(" ")
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export function normalizeHandle(value: string): string {
  const slug = value
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 30);
  return `@${slug || "synara"}`;
}

export function formatShortDate(day: string | null, locale?: string): string | null {
  if (!day) {
    return null;
  }
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) {
    return null;
  }
  return new Intl.DateTimeFormat(validLocale(locale), {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, date)));
}

export function formatHourLabel(hour: number, locale?: string): string {
  const normalized = ((hour % 24) + 24) % 24;
  const hourLocale = validLocale(locale);
  if (hourLocale) {
    return new Intl.DateTimeFormat(hourLocale, { hour: "numeric", timeZone: "UTC" }).format(
      new Date(Date.UTC(2026, 0, 1, normalized)),
    );
  }
  if (normalized === 0) return "12 AM";
  if (normalized === 12) return "12 PM";
  return normalized < 12 ? `${normalized} AM` : `${normalized - 12} PM`;
}

export function formatProviderLabel(provider: ProviderKind): string {
  switch (provider) {
    case "codex":
      return "Codex";
    case "claudeAgent":
      return "Claude";
    case "cursor":
      return "Cursor";
    case "devin":
      return "Devin";
    case "antigravity":
      return "Antigravity";
    case "grok":
      return "Grok";
    case "droid":
      return "Droid";
    case "opencode":
      return "OpenCode";
    case "pi":
      return "Pi";
    case "omp":
      return "Oh My Pi";
    case "mistralVibe":
      return "Mistral Vibe";
  }
}

export function formatProfileUsageBasis(metric: "tokens" | "turns"): string {
  return metric === "tokens" ? "tracked tokens" : "turns";
}

export function deriveInitials(name: string): string {
  const parts = name.split(/[\s._-]+/u).filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase() || "SY";
  }
  const single = parts[0] ?? name;
  return (single.slice(0, 2) || "SY").toUpperCase();
}
