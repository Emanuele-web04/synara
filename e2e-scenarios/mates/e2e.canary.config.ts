// SynMate on the Canary desktop flavor out of the box: no account, no billing. Kept out of the
// default run:
//
//   npx e2e run --config e2e.canary.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "canary",
  tests: "canary/**/*.e2e.ts",
  flags: ["--canary"],
  log: "app-canary",
});
