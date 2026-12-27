const MB = 1024 * 1024;
const DEFAULT_BACKEND_HEAP_FRACTION = 0.25;
const MIN_BACKEND_OLD_SPACE_MB = 3072;
const MAX_BACKEND_OLD_SPACE_MB = 8192;
const MIN_CONFIGURED_OLD_SPACE_MB = 1024;
const MAX_CONFIGURED_OLD_SPACE_MB = 32768;
const MAX_BACKEND_SEMI_SPACE_MB = 8;
// V8 sizes these for throughput: three 16 MB semi-spaces, and up to four times the live heap before the next major collection.
const BACKEND_HEAP_GROWING_PERCENT = 50;
const SEMI_SPACE_FLAG_PATTERN = /(?:^|\s)--max[-_]semi[-_]space[-_]size(?:=|\s|$)/;
const OLD_SPACE_FLAG_PATTERN = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:=|\s|$)/;

function parseConfiguredOldSpaceMb(value: string | null | undefined): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const parsed = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.min(MAX_CONFIGURED_OLD_SPACE_MB, Math.max(MIN_CONFIGURED_OLD_SPACE_MB, parsed));
}

export function resolveBackendMaxOldSpaceMb(input: {
  readonly configuredMb?: string | null | undefined;
  readonly totalMemoryBytes: number;
}): number {
  const configuredMb = parseConfiguredOldSpaceMb(input.configuredMb);
  if (configuredMb !== null) {
    return configuredMb;
  }

  const totalMemoryMb = Math.max(0, Math.floor(input.totalMemoryBytes / MB));
  const targetMb = Math.floor(totalMemoryMb * DEFAULT_BACKEND_HEAP_FRACTION);
  return Math.min(MAX_BACKEND_OLD_SPACE_MB, Math.max(MIN_BACKEND_OLD_SPACE_MB, targetMb));
}

export function withBackendHeapLimitArg(
  nodeOptions: string | undefined,
  maxOldSpaceMb: number,
): string[] {
  const existingOptions = nodeOptions?.trim() ?? "";
  if (OLD_SPACE_FLAG_PATTERN.test(existingOptions)) {
    return [];
  }

  return [`--max-old-space-size=${maxOldSpaceMb}`];
}

export function backendHeapGrowthArgs(nodeOptions: string | undefined): string[] {
  const semiSpaceArgs = SEMI_SPACE_FLAG_PATTERN.test(nodeOptions ?? "")
    ? []
    : [`--max-semi-space-size=${MAX_BACKEND_SEMI_SPACE_MB}`];
  return [...semiSpaceArgs, `--heap-growing-percent=${BACKEND_HEAP_GROWING_PERCENT}`];
}

export function resolveBackendNodeArgs(input: {
  readonly configuredMaxOldSpaceMb?: string | null | undefined;
  readonly existingNodeOptions?: string | undefined;
  readonly totalMemoryBytes: number;
}): string[] {
  const heapLimitArgs = withBackendHeapLimitArg(
    input.existingNodeOptions,
    resolveBackendMaxOldSpaceMb({
      configuredMb: input.configuredMaxOldSpaceMb,
      totalMemoryBytes: input.totalMemoryBytes,
    }),
  );
  return [...heapLimitArgs, ...backendHeapGrowthArgs(input.existingNodeOptions)];
}
