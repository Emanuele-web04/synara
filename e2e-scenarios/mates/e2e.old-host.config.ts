// SynMate against a host built before SynMate (a cross-version remote host): the same isolated
// Synara, with old-host-proxy.ts between the web app and the server. Kept out of the default run:
//
//   npx e2e run --config e2e.old-host.config.ts
import { scenarioConfig } from "./e2e.shared.ts";

export default scenarioConfig({
  name: "old-host",
  tests: "old-host/**/*.e2e.ts",
  flags: ["--old-host"],
  log: "app-old-host",
});
