import { createHash } from "node:crypto";

type Catalog = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface SourceMessage {
  /** `namespace:key`, including the plural suffix the target language needs. */
  readonly id: string;
  readonly text: string;
  /** The English message this one is written from. */
  readonly from: string;
  readonly plural?: string;
  /** Set when the message repeats another one, so it is copied instead of translated. */
  readonly copyOf?: string;
}

export function sourceHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

/** Expands English `_one`/`_other` pairs into the plural forms the target language uses. */
export function sourceMessages(english: Catalog, locale: string): SourceMessage[] {
  const rules = new Intl.PluralRules(locale);
  const { pluralCategories } = rules.resolvedOptions();
  // Romance languages only use "many" from one million up, where it reads like "other".
  const manyIsOther = rules.select(1_000_000) === "many" && rules.select(5) !== "many";
  const oneNeedsNumber = rules.select(21) === "one";
  return Object.entries(english).flatMap(([namespace, messages]) =>
    Object.entries(messages).flatMap(([key, text]): SourceMessage[] => {
      const base = key.replace(/_(?:one|other)$/, "");
      const one = messages[`${base}_one`];
      const other = messages[`${base}_other`];
      if (base === key || one === undefined || other === undefined)
        return [{ id: `${namespace}:${key}`, from: `${namespace}:${key}`, text }];
      if (key.endsWith("_one")) return [];
      return pluralCategories.map((plural) => {
        const id = `${namespace}:${base}_${plural}`;
        if (plural === "many" && manyIsOther)
          return {
            id,
            from: `${namespace}:${key}`,
            text: other,
            plural,
            copyOf: `${namespace}:${key}`,
          };
        const usesOne =
          plural === "one" &&
          !(oneNeedsNumber && other.includes("{{count}}") && !one.includes("{{count}}"));
        return {
          id,
          from: `${namespace}:${base}_${usesOne ? "one" : "other"}`,
          text: usesOne ? one : other,
          plural,
        };
      });
    }),
  );
}

export function currentTranslations(
  english: Catalog,
  locale: string,
  translations: Catalog,
  translatedFrom: Readonly<Record<string, string>>,
): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  for (const { id, from, text } of sourceMessages(english, locale)) {
    const separator = id.indexOf(":");
    const namespace = id.slice(0, separator);
    const key = id.slice(separator + 1);
    const value = translations[namespace]?.[key];
    if (value !== undefined && translatedFrom[from] === sourceHash(text)) {
      (result[namespace] ??= {})[key] = value;
    }
  }
  return result;
}
