import type { ProjectAgentConfig, ProjectAgentOverview } from "@synara/contracts";

export function projectAgentOverviewConfigured(
  overview: Pick<ProjectAgentOverview, "config"> | null | undefined,
): boolean {
  return overview?.config !== null && overview?.config !== undefined;
}

export function projectAgentOverviewWithConfig(
  overview: ProjectAgentOverview,
  config: ProjectAgentConfig,
): ProjectAgentOverview {
  return { ...overview, config, configured: projectAgentOverviewConfigured({ config }) };
}

type ActivityRow = { readonly id: string; readonly sequence: number };

export function mergeReloadedActivityPage<Row extends ActivityRow>(
  previous: readonly Row[],
  page: readonly Row[],
): Row[] {
  const newest = page.reduce((max, row) => Math.max(max, row.sequence), 0);
  const known = new Set(page.map((row) => row.id));
  const streamed = previous
    .filter((row) => row.sequence > newest && !known.has(row.id))
    .toSorted((left, right) => right.sequence - left.sequence);
  return [...streamed, ...page];
}

export function appendActivityPage<Row extends ActivityRow>(
  current: readonly Row[],
  page: readonly Row[],
): Row[] {
  const known = new Set(current.map((row) => row.id));
  return [...current, ...page.filter((row) => !known.has(row.id))];
}
