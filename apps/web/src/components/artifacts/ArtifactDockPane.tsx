import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import { useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useTranslation } from "~/i18n";
import { CommentIcon, DownloadIcon, RotateCcwIcon } from "~/lib/icons";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { downloadBlob } from "~/lib/browserDownload";
import { useStore } from "~/store";
import { DockPaneHeader } from "../chat/DockPaneHeader";
import { PanelStateMessage } from "../chat/PanelStateMessage";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { useOpenSynaraPlan } from "../settings/BillingSettingsPanel";
import { ArtifactPreview } from "./ArtifactPreview";
import { ArtifactShare } from "./ArtifactShare";
import {
  artifactPageKey,
  artifactVisibleToOwner,
  latestArtifact,
  libraryArtifactKey,
} from "./artifactPane";
import { useArtifactPage } from "./useArtifactPage";

export default function ArtifactDockPane({
  threadId,
  artifactId,
  onClose,
}: {
  threadId: ThreadId;
  artifactId: string;
  onClose: () => void;
}) {
  const { data: config } = useQuery(serverConfigQueryOptions());
  const ownerScope = config?.artifacts?.ownerScope;
  const latest = useStore((state) => latestArtifact(state, threadId, artifactId, ownerScope));
  // Library selections may predate the bounded chat activity window.
  const { data: selected } = useQuery<InlineVisualActivityPayload>({
    queryKey: libraryArtifactKey(threadId, artifactId, ownerScope),
    queryFn: skipToken,
  });
  const site =
    latest ?? (selected && artifactVisibleToOwner(selected, ownerScope) ? selected : null);
  const { t } = useTranslation();
  // The dock's pane slot is a flex row, so the header and the page must stack in a column of their own.
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col" data-testid="artifact-dock-pane">
      {!site || !config ? (
        <>
          <DockPaneHeader title={t("workspace:artifactTitle")} onClose={onClose} />
          <PanelStateMessage fill="flex">
            {t(!site ? "workspace:artifactUnavailable" : "workspace:artifactLoading")}
          </PanelStateMessage>
        </>
      ) : (
        <ArtifactDocument
          key={`${config.artifacts?.scope}:${artifactPageKey(site)}:${config.artifacts?.access}`}
          {...{ site, threadId, artifactId, onClose }}
        />
      )}
    </div>
  );
}

function ArtifactDocument({
  site,
  threadId,
  artifactId,
  onClose,
}: {
  site: InlineVisualActivityPayload;
  threadId: ThreadId;
  artifactId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const openPlan = useOpenSynaraPlan();
  const [commenting, setCommenting] = useState(false);
  const [generation, setGeneration] = useState(0);
  const page = useArtifactPage(threadId, artifactId, site);
  const { target, preview, local, granted, signedIn, title } = page;
  const html = preview.data;
  const editable = granted && !local;
  const locked = !local && !signedIn;
  return (
    <>
      <DockPaneHeader
        title={
          <span className="truncate" title={title}>
            {title}
          </span>
        }
        onClose={onClose}
        actions={
          <>
            {html && (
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
                  label={t("workspace:artifactDownload")}
                  tooltip={t("workspace:artifactDownload")}
                  onClick={() =>
                    downloadBlob(
                      new Blob([html], { type: "text/html;charset=utf-8" }),
                      title.replace(/[^\p{L}\p{N} _-]/gu, "_") + ".html",
                    )
                  }
                >
                  <DownloadIcon className="size-3.5" />
                </IconButton>
                {editable && (
                  <IconButton
                    label={t("workspace:artifactComment")}
                    tooltip={t("workspace:artifactComment")}
                    aria-pressed={commenting}
                    onClick={() => setCommenting((v) => !v)}
                  >
                    <CommentIcon className="size-3.5" />
                  </IconButton>
                )}
              </>
            )}
            <ArtifactShare page={page} />
          </>
        }
      />
      {locked ? (
        <PanelStateMessage fill="flex" className="flex-col gap-3">
          {t("workspace:artifactLocked")}
          <Button size="sm" onClick={openPlan}>
            {t("workspace:artifactUpgrade")}
          </Button>
        </PanelStateMessage>
      ) : !isDesktopPresentation ? (
        <PanelStateMessage fill="flex">{t("workspace:artifactDesktop")}</PanelStateMessage>
      ) : html ? (
        <>
          {!local && !granted && (
            <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1 text-ui-xs text-muted-foreground">
              {t("workspace:artifactReadOnly")}
              <Button size="xs" variant="ghost" onClick={openPlan}>
                {t("workspace:artifactUpgrade")}
              </Button>
            </div>
          )}
          <ArtifactPreview
            key={generation}
            {...target}
            title={title}
            html={html}
            commenting={editable && commenting}
            stopCommenting={() => setCommenting(false)}
          />
        </>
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
    </>
  );
}
