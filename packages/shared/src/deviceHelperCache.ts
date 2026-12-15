export const DEVICE_HELPER_CACHE_SEGMENTS = [
  "Library",
  "Caches",
  "synara",
  "device-helper",
] as const;

export const DEVICE_HELPER_BINARY_NAME = "synara-device-helper";

export const DEVICE_HELPER_SOURCE_DIR_ENV = "SYNARA_DEVICE_HELPER_SOURCE_DIR";

export function deviceHelperCacheKey(
  xcodebuildVersionOutput: string,
  sourceRevision?: string,
): string | null {
  const version = /Xcode\s+([\d.]+)/u.exec(xcodebuildVersionOutput)?.[1];
  const build = /Build version\s+(\S+)/u.exec(xcodebuildVersionOutput)?.[1];
  if (!version && !build) return null;
  const toolchain = `${version ?? "unknown"}-${build ?? "unknown"}`;
  return sourceRevision ? `${toolchain}-${sourceRevision}` : toolchain;
}

/** Hash the helper sources into the cache key, or a helper fix never invalidates a binary cached for the same Xcode. */
export interface DeviceHelperSourceFile {
  readonly name: string;
  readonly contents: string;
}

export function deviceHelperSourceRevision(files: readonly DeviceHelperSourceFile[]): string {
  // Name and contents both, sorted so directory order cannot make the same tree hash two ways.
  const canonical = [...files]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((file) => `${file.name}\0${file.contents}`)
    .join("\0");

  // FNV-1a 32-bit: no crypto import in a package shared with the browser; a collision only costs a missed rebuild.
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** `io` is injected so this stays browser-importable; server and smoke CLI must share this derivation or the server rebuilds. */
export async function readDeviceHelperSourceRevision(
  helperSourceDir: string,
  io: {
    readonly listSources: (dir: string) => Promise<readonly string[]>;
    readonly readFile: (file: string) => Promise<string>;
    readonly join: (...parts: string[]) => string;
  },
): Promise<string | undefined> {
  const sourcesDir = io.join(helperSourceDir, "Sources");
  const names = await io.listSources(sourcesDir).catch(() => null);
  if (names === null) return undefined;

  const files = await Promise.all(
    names.map(async (name) => ({
      name,
      contents: await io.readFile(io.join(sourcesDir, name)).catch(() => ""),
    })),
  );
  // build.sh drives the compile, so a change to it changes the binary too.
  const script = await io.readFile(io.join(helperSourceDir, "build.sh")).catch(() => "");
  return deviceHelperSourceRevision([...files, { name: "build.sh", contents: script }]);
}
