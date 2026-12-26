export function bareName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

const UNPRICEABLE = new Set(["<synthetic>", "synthetic", "opus", "sonnet", "haiku", "fable"]);

export function lookupRate<T>(table: ReadonlyMap<string, T>, model: string): T | null {
  let key = model.trim().toLowerCase();
  const bracket = key.indexOf("[");
  if (bracket !== -1) key = key.slice(0, bracket);
  if (!key || UNPRICEABLE.has(bareName(key))) return null;
  // A dated snapshot falls back to the undated name; a Gemini model priced differently by resellers uses Google's own gemini/ entry.
  const undated = key.replace(/-\d{8}$/u, "");
  return (
    table.get(key) ??
    table.get(undated) ??
    (undated.startsWith("gemini-") ? table.get(`gemini/${undated}`) : undefined) ??
    null
  );
}
