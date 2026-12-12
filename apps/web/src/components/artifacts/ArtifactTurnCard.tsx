import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "~/i18n";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { GlobeIcon } from "~/lib/icons";
import { useStore } from "~/store";
import { HtmlFilePreview } from "../HtmlFilePreview";
import { TurnPreviewCard } from "../chat/TurnPreviewCard";
import { Button } from "../ui/button";
import { ArtifactShare, useArtifactPublication } from "./ArtifactShare";
import { latestArtifact, openArtifactPane } from "./artifactPane";
import { MakeArtifactButton } from "./MakeArtifactButton";
import { useArtifactPage } from "./useArtifactPage";

export function ArtifactTurnCard({
  threadId,
  visual,
  artifactId,
}: {
  threadId: ThreadId;
  visual: InlineVisualActivityPayload;
  artifactId: string;
}) {
  const { t } = useTranslation();
  const latest = useStore((state) => latestArtifact(state, threadId, artifactId));
  const site = latest ?? visual;
  const open = () => openArtifactPane(threadId, artifactId);
  const host = useRef<HTMLDivElement>(null);
  // Only mount a sandbox and refresh link status for cards near the viewport.
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      rootMargin: "160px",
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const page = useArtifactPage(threadId, artifactId, site, visible);
  const { target, preview, local, granted, scope, signedIn } = page;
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
      title={site.title}
      summary={summary}
      className="max-w-[360px]"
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
        <div ref={host} className="relative aspect-[2/1] overflow-hidden bg-muted/40">
          {visible && preview.data && isDesktopPresentation ? (
            <div
              inert
              aria-hidden="true"
              className="pointer-events-none absolute start-0 top-0 flex h-[300%] w-[300%] origin-top-left scale-[0.333333] flex-col rtl:origin-top-right"
            >
              <HtmlFilePreview
                title={site.title}
                html={preview.data}
                truncated={false}
                reloadNonce={0}
              />
            </div>
          ) : (
            <div className="absolute inset-0 grid place-items-center text-muted-foreground">
              <GlobeIcon className="size-6" />
            </div>
          )}
          <button
            type="button"
            className="absolute inset-0 cursor-pointer bg-transparent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={open}
            aria-label={t("workspace:artifactOpenTitle", { title: site.title })}
          />
        </div>
      }
    >
      <Button size="xs" variant="ghost" onClick={open}>
        {t("workspace:artifactOpen")}
      </Button>
      {local ? (
        <MakeArtifactButton page={page} />
      ) : (
        signedIn && (
          <ArtifactShare
            key={scope + target.revision}
            granted={granted}
            scope={scope}
            target={target}
            canPublish={granted && !!preview.data}
          />
        )
      )}
    </TurnPreviewCard>
  );
}
