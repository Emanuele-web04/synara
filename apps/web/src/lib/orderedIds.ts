export function normalizeKnownIds<Id extends string>(
  ids: ReadonlyArray<string>,
  isKnown: (value: string) => value is Id,
): Id[] {
  const seen = new Set<Id>();
  const result: Id[] = [];
  for (const candidate of ids) {
    if (isKnown(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      result.push(candidate);
    }
  }
  return result;
}

export function placeNewIdAfter<Id extends string>(
  order: ReadonlyArray<Id>,
  savedOrder: ReadonlyArray<string>,
  id: Id,
  afterId: Id,
): Id[] {
  if (savedOrder.includes(id)) return [...order];
  const withoutId = order.filter((entry) => entry !== id);
  withoutId.splice(withoutId.indexOf(afterId) + 1, 0, id);
  return withoutId;
}

export function normalizeIdOrder<Id extends string>(
  order: ReadonlyArray<string>,
  defaults: ReadonlyArray<Id>,
  isKnown: (value: string) => value is Id,
): Id[] {
  const result = normalizeKnownIds(order, isKnown);
  const seen = new Set(result);
  for (const id of defaults) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}
