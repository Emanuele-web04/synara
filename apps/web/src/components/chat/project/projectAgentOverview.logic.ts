// FILE: projectAgentOverview.logic.ts
// Purpose: Single derivation of `configured` from config presence plus overview
//          patching helpers for stream events.
// Layer: Client logic
// Depends on: contracts project agent types.
//
// The server derives `configured` from `config !== null` when building an overview
// (ProjectAgentService.buildOverview) — it is never stored independently. Any client
// that patches an overview from a stream event must re-derive the flag from the same
// source instead of carrying a stale boolean.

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

/**
 * First Activity page reloaded while rows were also streaming in. Keeps the rows
 * newer than the page, newest first, and drops the older ones: the page's cursor
 * continues below it, so "load more" brings those back in order.
 */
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

/** Next Activity page below the loaded rows, without repeating a row already shown. */
export function appendActivityPage<Row extends ActivityRow>(
  current: readonly Row[],
  page: readonly Row[],
): Row[] {
  const known = new Set(current.map((row) => row.id));
  return [...current, ...page.filter((row) => !known.has(row.id))];
}
