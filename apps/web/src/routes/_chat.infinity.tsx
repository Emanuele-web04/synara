import { createFileRoute, redirect } from "@tanstack/react-router";

import { INFINITY_ON } from "~/betaFeatures";
import InfinityView from "~/components/infinity/InfinityView";

export const Route = createFileRoute("/_chat/infinity")({
  // Gated off, a deep link or a stale history entry lands on Home.
  beforeLoad: () => {
    if (!INFINITY_ON) throw redirect({ to: "/", replace: true });
  },
  component: InfinityView,
});
