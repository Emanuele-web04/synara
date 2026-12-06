import { createFileRoute } from "@tanstack/react-router";

import DecisionsView from "~/components/decisions/DecisionsView";

export const Route = createFileRoute("/_chat/decisions")({
  component: DecisionsView,
});
