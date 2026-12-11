// SynMate scenarios: e2e tests against a real, isolated Synara whose only provider is a scripted
// fake agent. See README.md.
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "desktop",
  tests: "scenarios/**/*.e2e.ts",
  log: "app",
});
