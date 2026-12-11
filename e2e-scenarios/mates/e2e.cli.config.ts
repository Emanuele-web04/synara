// The flavorless gate scenario: the same isolated Synara, started with no desktop flavor at all (as
// `npx synara` and headless servers run) and a local fake Account API. Kept out of the default run:
//
//   npx e2e run --config e2e.cli.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "cli",
  tests: "cli-gate/**/*.e2e.ts",
  flags: ["--cli"],
  log: "app-cli",
});
