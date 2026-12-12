import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { CommentIcon, RotateCcwIcon } from "~/lib/icons";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { ensureNativeApi } from "~/nativeApi";
import { useStore } from "~/store";
import { DockPaneHeader } from "../chat/DockPaneHeader";
import { PanelStateMessage } from "../chat/PanelStateMessage";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { useOpenSynaraPlan } from "../settings/BillingSettingsPanel";
import { ArtifactPreview } from "./ArtifactPreview";
import { ArtifactShare } from "./ArtifactShare";
import { latestArtifact } from "./artifactPane";

export default function ArtifactDockPane({
  threadId,
  artifactId,
  onClose,
}: {
  threadId: ThreadId;
  artifactId: string;
  onClose: () => void;
}) {
  const site = useStore((state) => latestArtifact(state, threadId, artifactId));
  const { data: config } = useQuery(serverConfigQueryOptions());
  const { t } = useTranslation();
  if (!site || !config)
    return (
      <>
        <DockPaneHeader title={t("workspace:artifactTitle")} onClose={onClose} />
        <PanelStateMessage fill="flex">
          {t(!site ? "workspace:artifactUnavailable" : "workspace:artifactLoading")}
        </PanelStateMessage>
      </>
    );
  const granted = config.artifacts?.access === "granted";
  const scope = config.artifacts?.scope ?? "";
  return (
    <ArtifactDocument
      key={`${scope}:${site.visualId}:${granted}`}
      scope={scope}
      {...{ site, threadId, artifactId, granted, onClose }}
    />
  );
}

function ArtifactDocument({
  scope,
  site,
  threadId,
  artifactId,
  granted,
  onClose,
}: {
  scope: string;
  site: InlineVisualActivityPayload;
  threadId: ThreadId;
  artifactId: string;
  granted: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const openPlan = useOpenSynaraPlan();
  const target = { threadId, artifactId, revision: site.visualId };
  const [commenting, setCommenting] = useState(false);
  const [generation, setGeneration] = useState(0);
  const preview = useQuery({
    queryKey: ["account", "artifact", scope, threadId, artifactId, site.visualId],
    queryFn: async () => {
      const result = await ensureNativeApi().orchestration.artifact({
        ...target,
        action: "preview",
      });
      if (!result.html) throw new Error("Missing artifact");
      return result.html;
    },
    enabled: granted && isDesktopPresentation,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DockPaneHeader
        title={
          <span className="truncate" title={site.title}>
            {site.title}
          </span>
        }
        onClose={onClose}
        actions={
          <>
            {granted && preview.data && (
              <>
                <IconButton
                  label={t("computer:panel_reload")}
                  tooltip={t("computer:panel_reload")}
                  onClick={() => {
                    setCommenting(false);
                    setGeneration((n) => n + 1);
                  }}
                >
                  <RotateCcwIcon className="size-3.5" />
                </IconButton>
                <IconButton
                  label={t("workspace:artifactComment")}
                  tooltip={t("workspace:artifactComment")}
                  aria-pressed={commenting}
                  variant={commenting ? "secondary" : "chrome"}
                  onClick={() => setCommenting((v) => !v)}
                >
                  <CommentIcon className="size-3.5" />
                </IconButton>
              </>
            )}
            <ArtifactShare
              scope={scope}
              target={target}
              canPublish={granted && Boolean(preview.data)}
            />
          </>
        }
      />
      {!granted ? (
        <PanelStateMessage fill="flex" className="flex-col gap-3">
          {t("workspace:artifactLocked")}
          <Button size="sm" onClick={openPlan}>
            {t("workspace:canvasUpgradeToPro")}
          </Button>
        </PanelStateMessage>
      ) : !isDesktopPresentation ? (
        <PanelStateMessage fill="flex">{t("workspace:artifactDesktop")}</PanelStateMessage>
      ) : preview.data ? (
        <ArtifactPreview
          key={generation}
          {...target}
          title={site.title}
          html={preview.data}
          commenting={commenting}
          stopCommenting={() => setCommenting(false)}
        />
      ) : (
        <PanelStateMessage fill="flex" className="flex-col gap-2">
          {preview.isError ? (
            <>
              {t("workspace:artifactUnavailable")}
              <Button size="xs" variant="outline" onClick={() => void preview.refetch()}>
                {t("common:common_retry")}
              </Button>
            </>
          ) : (
            t("workspace:artifactLoading")
          )}
        </PanelStateMessage>
      )}
    </div>
  );
}
