import type { ArtifactRequest, ArtifactShareResult } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "~/i18n";
import { ensureNativeApi } from "~/nativeApi";
import { GlobeIcon, LinkIcon } from "~/lib/icons";
import { Button } from "../ui/button";
import { CopyTextButton } from "../ui/copyTextButton";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import type { ArtifactPage } from "./useArtifactPage";
import { ArtifactUpgradeDialog } from "./ArtifactUpgradeDialog";

export function useArtifactPublication(
  scope: string,
  target: Omit<ArtifactRequest, "action">,
  enabled: boolean,
) {
  const queryKey = ["account", "artifactShare", scope, target.threadId, target.artifactId] as const;
  const request = async (
    action: "status" | "publish" | "revoke",
    expectedPublicationUrl?: string | null,
  ): Promise<ArtifactShareResult> => {
    const result = await ensureNativeApi().orchestration.artifact({
      ...target,
      action,
      ...(action === "publish" && expectedPublicationUrl !== undefined
        ? { expectedPublicationUrl }
        : {}),
    });
    if (result.publication === undefined) throw new Error("Missing publication state");
    return { publication: result.publication };
  };
  const status = useQuery({
    queryKey,
    queryFn: () => request("status"),
    enabled,
    retry: false,
    // Keep publication status warm across scroll/popover toggles within staleTime.
    gcTime: 5 * 60_000,
    staleTime: 30_000,
  });
  return { queryKey, request, status };
}

export function ArtifactShare({ page }: { page: ArtifactPage }) {
  if (page.local && !page.granted) return <ArtifactUpgradeDialog disabled={!page.ready} />;
  if (!page.signedIn) return null;
  return <PublishPopover page={page} />;
}

function PublishPopover({ page }: { page: ArtifactPage }) {
  const { scope, target, local, granted, preview } = page;
  const canPublish = granted && !local && !!preview.data;
  const { t } = useTranslation();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const { queryKey, request, status } = useArtifactPublication(scope, target, open && !local);
  // This only creates a private copy. Wait for the converted revision to
  // arrive in the thread and render before enabling the separate upload.
  const convert = useMutation({
    mutationFn: () => ensureNativeApi().orchestration.artifact({ ...target, action: "convert" }),
    retry: false,
  });
  const update = useMutation({
    mutationFn: (action: "publish" | "revoke") =>
      request(action, status.data?.publication?.url ?? null),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: (result) => client.setQueryData(queryKey, result),
    onError: () => void status.refetch(),
  });
  const published = status.data?.publication;
  const busy = update.isPending || status.isFetching;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && local && !convert.isPending) convert.mutate();
      }}
    >
      <PopoverTrigger
        disabled={local && !preview.data}
        render={<Button size="xs" variant="outline" />}
      >
        {local ? <GlobeIcon className="size-3.5" /> : <LinkIcon className="size-3.5" />}
        {t(local ? "workspace:artifactMakePublic" : "workspace:artifactShare")}
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-80 max-w-[90vw]">
        <div className="flex flex-col gap-3">
          <PopoverTitle className="text-ui-lg">{t("workspace:artifactShareTitle")}</PopoverTitle>
          <PopoverDescription className="text-ui-sm">
            {granted ? t("workspace:artifactShareHint") : t("workspace:artifactHostingHint")}
          </PopoverDescription>
          {!local && (status.isError || update.isError) ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {t("workspace:artifactShareFailed")}
            </p>
          ) : null}
          {local && convert.isError ? (
            <p role="alert" className="text-ui-sm text-destructive">
              {t("workspace:artifactConvertFailed")}
            </p>
          ) : !local && status.isError ? (
            <Button size="xs" variant="outline" onClick={() => void status.refetch()}>
              {t("common:common_retry")}
            </Button>
          ) : local || !status.data ? (
            <span role="status" className="text-ui-sm">
              {t("workspace:artifactLoading")}
            </span>
          ) : (
            <>
              {published ? (
                <>
                  <div className="flex items-center gap-1 rounded-lg border border-border p-1 ps-2">
                    <span
                      className="min-w-0 flex-1 select-all truncate text-ui-sm"
                      title={published.url}
                    >
                      {published.url}
                    </span>
                    <CopyTextButton
                      label={t("workspace:artifactLink")}
                      text={published.url}
                      iconOnly
                    />
                  </div>
                  <span className="text-ui-xs text-muted-foreground">
                    {!granted
                      ? t("workspace:artifactLocalCopy")
                      : published.revision === target.revision
                        ? t("workspace:artifactCurrent")
                        : t("workspace:artifactPending")}
                  </span>
                </>
              ) : !canPublish ? (
                <p className="text-ui-sm">{t("workspace:artifactPrivate")}</p>
              ) : null}
              <div className="flex items-center justify-end gap-2">
                {published && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => update.mutate("revoke")}
                  >
                    {t("workspace:artifactRevoke")}
                  </Button>
                )}
                {canPublish && published?.revision !== target.revision && (
                  <Button size="xs" disabled={busy} onClick={() => update.mutate("publish")}>
                    {published ? t("workspace:artifactUpdate") : t("workspace:artifactPublish")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
