// FILE: providerInstanceConfigValues.ts
// Purpose: Typed readers for the opaque launch config carried by a provider instance.
// Layer: Settings model
// Exports: readConfigString, readConfigBoolean, readConfigEnum, readConfigStringArray

function readConfigRecord(config: unknown): Record<string, unknown> | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  return config as Record<string, unknown>;
}

export function readConfigString(config: unknown, key: string): string {
  const value = readConfigRecord(config)?.[key];
  return typeof value === "string" ? value : "";
}

export function readConfigBoolean(config: unknown, key: string): boolean {
  return readConfigRecord(config)?.[key] === true;
}

export function readConfigEnum<Value extends string>(
  config: unknown,
  key: string,
  values: ReadonlyArray<Value>,
): Value | undefined {
  const value = readConfigRecord(config)?.[key];
  return typeof value === "string" && (values as ReadonlyArray<string>).includes(value)
    ? (value as Value)
    : undefined;
}

export function readConfigStringArray(config: unknown, key: string): string[] {
  const value = readConfigRecord(config)?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}
