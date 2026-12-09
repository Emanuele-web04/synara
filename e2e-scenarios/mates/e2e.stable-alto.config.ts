// The Stable Alto lifecycle: the Stable flavor with the billing UI a Stable desktop build ships
// (Polar sandbox) and a switchable fake Account API (fake-account-switch.ts). Kept out of the
// default run, and out of the Stable gate run so neither sees the other's account state:
//
//   npx e2e run --config e2e.stable-alto.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "stable-alto",
  tests: "stable-alto/**/*.e2e.ts",
  flags: ["--stable", "--alto-ui"],
  log: "app-stable-alto",
});
