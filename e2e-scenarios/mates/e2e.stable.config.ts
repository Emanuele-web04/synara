// The Stable gate scenario: the same isolated Synara, started as the Stable desktop flavor with a
// local fake Account API (see fake-account.ts). Kept out of the default run:
//
//   npx e2e run --config e2e.stable.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "stable",
  tests: "stable-gate/**/*.e2e.ts",
  flags: ["--stable"],
  log: "app-stable",
});
