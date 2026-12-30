import { Schema, SchemaTransformation } from "effect";
import { TrimmedNonEmptyString } from "./baseSchemas";

const PROVIDER_SLUG_MAX_CHARS = 64;
const PROVIDER_SLUG_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
const ENVIRONMENT_VARIABLE_NAME_MAX_CHARS = 128;
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const JsonUnknown: Schema.Codec<unknown, unknown> = Schema.Json.pipe(
  Schema.decodeTo(
    Schema.Unknown,
    SchemaTransformation.transform({
      decode: (value): unknown => value,
      encode: (value): Schema.Json => value as Schema.Json,
    }),
  ),
);

const ProviderSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROVIDER_SLUG_MAX_CHARS),
  Schema.isPattern(PROVIDER_SLUG_PATTERN),
);

export const ProviderDriverKind = ProviderSlug;
export type ProviderDriverKind = typeof ProviderDriverKind.Type;
const isProviderDriverKindValue = Schema.is(ProviderDriverKind);
export const isProviderDriverKind = (value: unknown): value is ProviderDriverKind =>
  isProviderDriverKindValue(value);

export const ProviderInstanceId = ProviderSlug;
export type ProviderInstanceId = typeof ProviderInstanceId.Type;

export const ProviderInstanceRef = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
});
export type ProviderInstanceRef = typeof ProviderInstanceRef.Type;

export const ProviderInstanceEnvironmentVariableName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ENVIRONMENT_VARIABLE_NAME_MAX_CHARS),
  Schema.isPattern(ENVIRONMENT_VARIABLE_NAME_PATTERN),
);
export type ProviderInstanceEnvironmentVariableName =
  typeof ProviderInstanceEnvironmentVariableName.Type;

export const ProviderInstanceEnvironmentVariable = Schema.Struct({
  name: ProviderInstanceEnvironmentVariableName,
  value: Schema.optional(Schema.String).pipe(Schema.withDecodingDefault(() => "")),
  sensitive: Schema.optional(Schema.Boolean).pipe(Schema.withDecodingDefault(() => false)),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});
export type ProviderInstanceEnvironmentVariable = typeof ProviderInstanceEnvironmentVariable.Type;

export const ProviderInstanceEnvironment = Schema.Array(ProviderInstanceEnvironmentVariable);
export type ProviderInstanceEnvironment = typeof ProviderInstanceEnvironment.Type;

export const PROVIDER_ACCOUNT_ICON_MAX_EDGE = 48;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

export const ProviderAccountIconDataUrl = Schema.String.check(
  Schema.isMaxLength(16_384),
  Schema.isPattern(
    /^data:image\/png;base64,(?=iVBORw0KGgoAAAANSUhEUg)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/,
  ),
  Schema.makeFilter((dataUrl: string) => {
    const header = dataUrl.slice(PNG_DATA_URL_PREFIX.length, PNG_DATA_URL_PREFIX.length + 32);
    if (!/^[A-Za-z0-9+/]{32}$/.test(header)) return false;
    const bytes = Uint8Array.from(atob(header), (character) => character.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return (
      width > 0 &&
      height > 0 &&
      width <= PROVIDER_ACCOUNT_ICON_MAX_EDGE &&
      height <= PROVIDER_ACCOUNT_ICON_MAX_EDGE
    );
  }),
);

export const ProviderInstanceConfig = Schema.Struct({
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  iconDataUrl: Schema.optionalKey(ProviderAccountIconDataUrl),
  hideAccountName: Schema.optionalKey(Schema.Boolean),
  environment: Schema.optionalKey(ProviderInstanceEnvironment),
  enabled: Schema.optionalKey(Schema.Boolean),
  config: Schema.optionalKey(JsonUnknown),
});
export type ProviderInstanceConfig = typeof ProviderInstanceConfig.Type;

export const ProviderInstanceConfigMap = Schema.Record(ProviderInstanceId, ProviderInstanceConfig);
export type ProviderInstanceConfigMap = typeof ProviderInstanceConfigMap.Type;

export function defaultInstanceIdForDriver(driver: ProviderDriverKind): ProviderInstanceId {
  return driver;
}
