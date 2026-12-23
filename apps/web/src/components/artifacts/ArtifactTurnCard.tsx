import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { useInViewport } from "~/hooks/useInViewport";
import { useTranslation } from "~/i18n";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { useStore } from "~/store";
import { TurnPreviewCard } from "../chat/TurnPreviewCard";
import { Button } from "../ui/button";
import { ArtifactShare, useArtifactPublication } from "./ArtifactShare";
import { ArtifactThumbnail } from "./ArtifactThumbnail";
import {
  artifactPageKey,
  artifactVisibleToOwner,
  latestArtifact,
  openArtifactPane,
} from "./artifactPane";
import { useArtifactPage } from "./useArtifactPage";

interface ArtifactTurnCardProps {
  threadId: ThreadId;
  visual: InlineVisualActivityPayload;
  artifactId: string;
  onOpenPane?: () => void;
}

export function ArtifactTurnCard(props: ArtifactTurnCardProps) {
  const { data: config } = useQuery(serverConfigQueryOptions());
  const ownerScope = config?.artifacts?.ownerScope;
  if (!artifactVisibleToOwner(props.visual, ownerScope)) return null;
  return <OwnedArtifactTurnCard {...props} ownerScope={ownerScope} />;
}

function OwnedArtifactTurnCard({
  threadId,
  visual,
  artifactId,
  ownerScope,
  onOpenPane,
}: ArtifactTurnCardProps & { ownerScope: string | undefined }) {
  const { t } = useTranslation();
  const latest = useStore((state) => latestArtifact(state, threadId, artifactId, ownerScope));
  const site = latest ?? visual;
  const open = () => {
    openArtifactPane(threadId, artifactId);
    onOpenPane?.();
  };
  const host = useRef<HTMLDivElement>(null);
  const visible = useInViewport(host);
  const page = useArtifactPage(threadId, artifactId, site, visible);
  const { target, preview, local, granted, scope, signedIn, title } = page;
  const { status } = useArtifactPublication(scope, target, visible && !local && signedIn);
  const published = status.data?.publication;
  const summary = local
    ? t("workspace:websiteLocal")
    : signedIn && !granted
      ? t("workspace:artifactLocalCopy")
      : !status.data
        ? t("workspace:artifactTitle")
        : !published
          ? t("workspace:artifactDraft")
          : published.revision === target.revision
            ? t("workspace:artifactPublished")
            : t("workspace:artifactChanges");
  return (
    <TurnPreviewCard
      title={title}
      summary={summary}
      className="max-w-[360px] rounded-[13px] shadow-xs"
      footerClassName="h-auto min-h-14 py-2.5 pe-2.5 ps-3.5"
      note={
        local &&
        site.shareRequested &&
        page.ready &&
        !granted && (
          <p className="border-t border-border px-3 py-2 text-ui-xs leading-snug text-muted-foreground">
            {t("workspace:artifactLocalHint")}
          </p>
        )
      }
      preview={
        <div ref={host} className="relative aspect-[358/173] overflow-hidden bg-muted/40">
          <ArtifactThumbnail title={title} html={visible ? preview.data : undefined} />
          <button
            type="button"
            className="absolute inset-0 cursor-pointer bg-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={open}
            aria-label={t("workspace:artifactOpenTitle", { title })}
          />
        </div>
      }
    >
      <Button size="xs" variant="ghost" onClick={open}>
        {t("workspace:artifactOpen")}
      </Button>
      <ArtifactShare key={`${scope}:${artifactPageKey(site)}`} page={page} />
    </TurnPreviewCard>
  );
}
