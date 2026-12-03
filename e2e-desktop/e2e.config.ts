import type { E2EConfig } from "e2e";
import web from "@e2e-dev/web";

export default {
  targets: [
    {
      name: "web",
      engine: web(),
      app: { url: "http://localhost:5733" },
    },
  ],
} satisfies E2EConfig;
