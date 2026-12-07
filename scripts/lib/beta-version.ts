// Shared beta version math for the stable-to-beta cut and the 6-hour cadence.
// The next Stable base is assumed to be the next patch after the latest stable
// tag, or the version already checked into main when that is higher. A beta for
// a higher base makes a lower series unreachable, so callers skip instead.
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const BETA_TAG = /^v(\d+\.\d+\.\d+)-beta\.(\d+)$/;
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

export function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function highestStableTag(tags: readonly string[]): string | null {
  const stable = tags.filter((tag) => STABLE_TAG.test(tag));
  stable.sort((left, right) => compareVersions(left.slice(1), right.slice(1)));
  return stable.at(-1) ?? null;
}

export function nextBetaBase(stableVersion: string, checkedOutVersion: string | null): string {
  if (!STABLE_VERSION.test(stableVersion)) {
    throw new Error(`Expected a stable X.Y.Z version, got: ${stableVersion}`);
  }
  const [major = 0, minor = 0, patch = 0] = stableVersion.split(".").map(Number);
  const nextPatch = `${major}.${minor}.${patch + 1}`;
  if (!checkedOutVersion || !STABLE_VERSION.test(checkedOutVersion)) return nextPatch;
  return compareVersions(checkedOutVersion, nextPatch) > 0 ? checkedOutVersion : nextPatch;
}

function parseBetaTag(tag: string): { base: string; number: number } | null {
  const match = BETA_TAG.exec(tag);
  return match ? { base: match[1]!, number: Number(match[2]) } : null;
}

export function latestBetaTag(tags: readonly string[], base: string): string | null {
  const betas = tags
    .map(parseBetaTag)
    .filter((beta): beta is { base: string; number: number } => beta?.base === base);
  betas.sort((left, right) => left.number - right.number);
  return betas.at(-1) ? `v${base}-beta.${betas.at(-1)!.number}` : null;
}

export function nextBetaNumber(tags: readonly string[], base: string): number {
  const latest = latestBetaTag(tags, base);
  const parsed = latest ? parseBetaTag(latest) : null;
  return (parsed?.number ?? 0) + 1;
}

export function higherBaseBetaTag(tags: readonly string[], base: string): string | null {
  const higher = tags
    .map(parseBetaTag)
    .filter(
      (beta): beta is { base: string; number: number } =>
        beta !== null && compareVersions(beta.base, base) > 0,
    )
    .sort((left, right) => compareVersions(left.base, right.base) || left.number - right.number);
  const highest = higher.at(-1);
  return highest ? `v${highest.base}-beta.${highest.number}` : null;
}
