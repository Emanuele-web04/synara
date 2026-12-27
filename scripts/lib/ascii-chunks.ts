type BundleOutput = { type: "chunk"; code: string } | { type: "asset" };

const escapeUnit = (unit: string) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** Escapes every non-ASCII character of JavaScript source. `raw` template text and `RegExp.source` change; identifiers outside the BMP and non-ASCII whitespace become syntax errors. */
export function toAsciiSource(source: string): string {
  return source.replace(
    /(\\*)([^\p{ASCII}]+)/gu,
    (_match, backslashes: string, characters: string) => {
      const escaped = characters.replace(/[^]/g, escapeUnit);
      // An odd run ends in a backslash that already escapes the first character.
      return (backslashes.length % 2 === 1 ? backslashes.slice(1) : backslashes) + escaped;
    },
  );
}

/**
 * One character above U+00FF makes V8 keep a whole chunk's source as UTF-16, twice its size on disk,
 * for as long as the process runs.
 */
export function asciiChunks() {
  return {
    name: "synara:ascii-chunks",
    generateBundle(
      this: { parse(code: string): unknown },
      _options: unknown,
      bundle: Record<string, BundleOutput>,
    ) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const code = toAsciiSource(output.code);
        if (code === output.code) continue;
        this.parse(code);
        output.code = code;
      }
    },
  };
}
