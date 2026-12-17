import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { buildLocalImageUrl, normalizeMarkdownImagePath } from "~/lib/localImageUrls";
import { projectLocalPreviewGrantQueryOptions } from "~/lib/projectReactQuery";

import { LocalVideoPreview } from "../LocalVideoPreview";

export interface GeneratedMarkdownVideoProps {
  src: string;
  alt: string;
  cwd: string | undefined;
  threadId?: string | null | undefined;
  isLinked?: boolean;
}

export function GeneratedMarkdownVideo(props: GeneratedMarkdownVideoProps) {
  const [retryRevision, setRetryRevision] = useState(0);
  return (
    <GeneratedMarkdownVideoContent
      key={JSON.stringify([props.src, props.cwd, props.threadId, retryRevision])}
      {...props}
      cacheKey={retryRevision || undefined}
      onRetry={() => setRetryRevision((revision) => revision + 1)}
    />
  );
}

function GeneratedMarkdownVideoContent(
  props: GeneratedMarkdownVideoProps & {
    cacheKey: number | undefined;
    onRetry: () => void;
  },
) {
  const { src, cwd } = props;
  const queryClient = useQueryClient();
  // Outside-workspace files need a short-lived grant: requested after the plain URL fails, renewed at use (long videos outlive it).
  const resolveGrantedUrl = async (download: boolean) => {
    const grant = await queryClient.fetchQuery(
      projectLocalPreviewGrantQueryOptions({
        path: normalizeMarkdownImagePath(src),
        cwd,
        threadId: props.threadId,
        // An HTTP denial must not reuse a token invalidated by a server restart.
        staleTime: 0,
      }),
    );
    return buildLocalImageUrl({
      src,
      cwd,
      canonicalPath: grant.canonicalPath,
      grant: grant.grant,
      download,
      ...(download ? {} : { cacheKey: props.cacheKey }),
    });
  };

  return (
    <LocalVideoPreview
      variant="inline"
      src={src}
      cwd={cwd}
      cacheKey={props.cacheKey}
      label={props.alt}
      isLinked={props.isLinked}
      resolveRecoveryUrl={() => resolveGrantedUrl(false)}
      // A download cannot wait for a playback failure to learn it needs a grant (hosts that cannot stream never load the video), so ask up front.
      resolveDownloadUrl={() =>
        resolveGrantedUrl(true).catch(() => buildLocalImageUrl({ src, cwd, download: true }))
      }
      onRetry={props.onRetry}
    />
  );
}
