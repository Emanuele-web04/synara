import { WEB_SEARCH_CONNECTOR_PRESET_ID } from "@synara/shared/mcpConnectors";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "~/components/ui/button";
import { DisclosureChevron } from "~/components/ui/DisclosureChevron";
import { DisclosureRegion } from "~/components/ui/DisclosureRegion";
import { ProposalActions } from "~/components/ui/proposal-actions";
import { MCP_CONNECTORS_QUERY_KEY } from "~/lib/mcpConnectorsReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import {
  MCP_CONNECTOR_CARD_CLASS_NAME,
  McpConnectorCardHeader,
  McpConnectorDetails,
  WebSearchPrivacyLink,
} from "./McpConnectorCard";
import { t } from "~/i18n";
import { Translation } from "~/i18n/Translation";

export const MCP_CONNECTOR_PROPOSALS_QUERY_KEY = ["server", "mcpConnectorProposals"] as const;
export function mcpConnectorProposalsQueryOptions() {
  return {
    queryKey: MCP_CONNECTOR_PROPOSALS_QUERY_KEY,
    queryFn: () => ensureNativeApi().server.listMcpConnectorProposals(),
    refetchInterval: 5_000,
    retry: false,
  } as const;
}

export function McpConnectorProposalCard({ proposalId }: { proposalId: string }) {
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const detailsId = useId();
  const client = useQueryClient();
  const query = useQuery(mcpConnectorProposalsQueryOptions());
  const proposal = query.data?.find((entry) => entry.proposalId === proposalId);
  const mutation = useMutation({
    mutationFn: (resolution: "accepted" | "dismissed") =>
      ensureNativeApi().server.resolveMcpConnectorProposal({ proposalId, resolution }),
    onSuccess: async (result) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: MCP_CONNECTORS_QUERY_KEY }),
        client.invalidateQueries({ queryKey: MCP_CONNECTOR_PROPOSALS_QUERY_KEY }),
      ]);
      if (result.authorizationUrl)
        await ensureNativeApi().shell.openExternal(result.authorizationUrl);
    },
  });
  if (!proposal)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {query.isError
          ? t("settings:openConnectorsOnTheOwningComputerToReview")
          : t("settings:loadingConnectorProposal")}
      </p>
    );
  const connector = proposal.connector;
  const pending = proposal.state === "pending";
  const webSearch =
    proposal.action === "add" && connector.presetId === WEB_SEARCH_CONNECTOR_PRESET_ID;
  const reviewOpen = pending && reviewingId === proposalId;
  return (
    <section
      className={`${MCP_CONNECTOR_CARD_CLASS_NAME} w-full max-w-xl`}
      aria-label={t("settings:connectornameConnectorProposal", { connectorName: connector.name })}
    >
      <McpConnectorCardHeader
        connector={connector}
        subtitle={webSearch ? t("settings:webSearch") : undefined}
      />
      {pending ? (
        <p className="mt-4 text-ui-sm text-muted-foreground">
          {proposal.action === "remove" ? (
            t("settings:removeConnectornameFromSynaraAndStopAccessFrom", {
              connectorName: connector.name,
            })
          ) : webSearch ? (
            <Translation
              message="settings:webSearchProposal"
              values={{ name: connector.name }}
              components={{ privacyLink: <WebSearchPrivacyLink /> }}
            />
          ) : (
            t("settings:connectConnectornameToUseItsToolsInNew", {
              connectorName: connector.name,
            })
          )}
        </p>
      ) : null}
      {reviewOpen ? (
        <Button
          type="button"
          variant="ghost"
          size="chip"
          aria-expanded={reviewOpen}
          aria-controls={detailsId}
          onClick={() => setReviewingId(null)}
          className="mt-4"
        >
          {t("settings:connectionDetails")}
          <DisclosureChevron open={reviewOpen} className="size-3.5" />
        </Button>
      ) : null}
      <DisclosureRegion open={reviewOpen}>
        <div id={detailsId} className="space-y-4 pt-4">
          {proposal.source ? (
            <p className="text-ui-sm text-muted-foreground [overflow-wrap:anywhere]">
              {t("settings:foundInSource", { source: proposal.source })}
            </p>
          ) : null}
          <McpConnectorDetails connector={connector} />
          {proposal.action === "add" ? (
            <p className="text-ui-sm text-muted-foreground">
              {connector.transport === "stdio"
                ? t("settings:approvalRunsThisCommandOnThisComputerIts")
                : t("settings:approvalConnectsToThisUrlAndOpensOauth")}
            </p>
          ) : null}
        </div>
      </DisclosureRegion>
      {pending ? (
        <div className="mt-4 flex justify-end">
          <ProposalActions
            pending={mutation.isPending}
            acceptLabel={
              webSearch
                ? t("settings:webSearchTurnOn")
                : reviewOpen
                  ? proposal.action === "remove"
                    ? "Remove connector"
                    : "Approve connector"
                  : "Review connection"
            }
            onResolve={(resolution) => {
              if (resolution === "accepted" && !reviewOpen && !webSearch)
                setReviewingId(proposalId);
              else mutation.mutate(resolution);
            }}
          />
        </div>
      ) : (
        <p className="mt-4 text-ui-sm text-muted-foreground">
          {proposal.state === "accepted"
            ? proposal.action === "remove"
              ? t("settings:connectorRemoved")
              : webSearch
                ? t("settings:webSearchOn")
                : t("settings:approvedAvailableInNewChatsAfterConnection")
            : t("settings:dismissed")}
        </p>
      )}
      {mutation.isError ? (
        <p role="alert" className="mt-3 text-ui-sm text-destructive">
          {mutation.error instanceof Error
            ? mutation.error.message
            : t("settings:couldNotApplyThisProposal")}
        </p>
      ) : null}
    </section>
  );
}
