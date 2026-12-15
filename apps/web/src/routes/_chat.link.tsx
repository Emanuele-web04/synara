import { createFileRoute } from "@tanstack/react-router";
import { DeviceLinkApproval } from "~/components/hosts/DeviceLinkApproval";

export const Route = createFileRoute("/_chat/link")({
  component: DeviceLinkApproval,
});
