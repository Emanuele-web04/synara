export type RootOutput = { readonly help: string; readonly version: string };
declare const __SYNARA_CLI_OUTPUT__: {
  readonly plain: RootOutput;
  readonly color: RootOutput;
} | null;

// Only exact informational invocations can skip parsing and desktop lifecycle setup.
const flag = process.argv.length === 3 ? process.argv[2] : undefined;
if (
  __SYNARA_CLI_OUTPUT__ &&
  process.env.SYNARA_DESKTOP_PARENT_STDIN !== "1" &&
  (flag === "--help" || flag === "-h" || flag === "--version")
) {
  const { plain, color } = __SYNARA_CLI_OUTPUT__;
  const output = process.stdout.isTTY && process.env.NO_COLOR !== "1" ? color : plain;
  process.stdout.write(flag === "--version" ? output.version : output.help);
} else {
  await import("./index");
}
