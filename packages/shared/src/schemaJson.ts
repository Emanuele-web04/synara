import { Exit, Result, Schema } from "effect";

export const decodeJsonResult = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
) => {
  const decode = Schema.decodeExit(Schema.fromJsonString(schema));
  return (input: string) => {
    const result = decode(input);
    if (Exit.isFailure(result)) {
      return Result.fail(result.cause);
    }
    return Result.succeed(result.value);
  };
};

export function estimateJsonChars(value: Schema.Json, budget: number, depth = 0): number {
  if (typeof value === "string") return value.length;
  if (value === null || typeof value !== "object") return 8;
  if (depth >= 32) return budget + 1;
  let chars = 2;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = (value as Readonly<Record<string, Schema.Json>>)[key]!;
    chars += key.length + 2;
    if (chars > budget) break;
    chars += estimateJsonChars(entry, budget - chars, depth + 1);
    if (chars > budget) break;
  }
  return chars;
}
