import { lookupRate } from "@synara/shared/modelRate";
import { humanizeModelSlug } from "@synara/shared/modelName";
import type { PublicProfileModelUsage } from "./publicProfile";

export type ModelUsageGroup = {
  provider: string;
  model: string;
  displayName: string;
  tokens: number;
  turns: number;
  reasoning: string[];
  inputUsd: number | null;
};

const BUILD_DATE_SUFFIX = /[-_]\d{8}$/u;

export function summarizeModelUsage(
  rows: readonly PublicProfileModelUsage[],
  rates?: ReadonlyMap<string, number>,
) {
  let pricedTokens = 0;
  let inputUsd = 0;
  const groups = new Map<string, ModelUsageGroup & { reasoningTokens: Map<string, number> }>();
  for (const row of rows) {
    const model = row.model.replace(BUILD_DATE_SUFFIX, "");
    const key = `${row.provider}\u0000${model.toLowerCase()}`;
    const group = groups.get(key) ?? {
      provider: row.provider,
      model,
      displayName: humanizeModelSlug(model),
      tokens: 0,
      turns: 0,
      reasoning: [],
      inputUsd: 0,
      reasoningTokens: new Map<string, number>(),
    };
    if (row.tokens > 0) {
      const rate = rates ? lookupRate(rates, row.model) : null;
      if (rate === null) {
        group.inputUsd = null;
      } else {
        const amount = row.tokens * rate;
        pricedTokens += row.tokens;
        inputUsd += amount;
        if (group.inputUsd !== null) group.inputUsd += amount;
      }
    }
    group.tokens += row.tokens;
    group.turns += row.turns;
    if (row.reasoning) {
      group.reasoningTokens.set(
        row.reasoning,
        (group.reasoningTokens.get(row.reasoning) ?? 0) + row.tokens,
      );
    }
    groups.set(key, group);
  }
  const models = [...groups.values()]
    .map(({ reasoningTokens, ...group }) => ({
      ...group,
      reasoning: [...reasoningTokens.entries()]
        .toSorted((left, right) => right[1] - left[1])
        .map(([level]) => level),
    }))
    .toSorted((left, right) => right.tokens - left.tokens);
  return { models, pricedTokens, inputUsd };
}

export function groupModelUsage(rows: readonly PublicProfileModelUsage[]): ModelUsageGroup[] {
  return summarizeModelUsage(rows).models;
}
