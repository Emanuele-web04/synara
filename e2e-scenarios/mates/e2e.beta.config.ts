// SynMate on the Beta desktop flavor out of the box: no account, no billing. Kept out of the
// default run:
//
//   npx e2e run --config e2e.beta.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "beta",
  tests: "beta/**/*.e2e.ts",
  flags: ["--beta"],
  log: "app-beta",
});
