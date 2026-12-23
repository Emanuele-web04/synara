export function joinedAgo(createdAt: string, localToday?: string): string | null {
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return null;
  const today = localToday ? new Date(`${localToday}T00:00:00Z`) : new Date();
  const createdDay = Date.UTC(
    created.getUTCFullYear(),
    created.getUTCMonth(),
    created.getUTCDate(),
  );
  const todayDay = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const days = Math.max(0, Math.round((todayDay - createdDay) / 86_400_000));
  if (days === 0) return "Joined today";
  if (days === 1) return "Joined yesterday";
  return `Joined ${days.toLocaleString("en-US")} days ago`;
}

export function formatStreakShort(days: number): string {
  return days <= 0 ? "—" : `${days.toLocaleString("en-US")}d`;
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const compactUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatInputUsd(amount: number | null, compact = false): string {
  if (amount === null) return "—";
  if (amount > 0 && amount < 0.01) return "<$0.01";
  return compact && amount >= 1000 ? compactUsd.format(amount) : usd.format(amount);
}
