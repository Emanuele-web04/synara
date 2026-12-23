import type { InlineVisualActivityPayload, ThreadId } from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { inlineVisualQueryOptions } from "~/lib/providerReactQuery";
import { serverConfigQueryOptions } from "~/lib/serverReactQuery";
import { ensureNativeApi } from "~/nativeApi";

export function useArtifactPage(
  threadId: ThreadId,
  artifactId: string,
  site: InlineVisualActivityPayload,
  visible = true,
) {
  const { data: config } = useQuery(serverConfigQueryOptions());
  const access = config?.artifacts;
  const granted = access?.access === "granted";
  const scope = access?.scope ?? "";
  const local = site.format === "website";
  const target = { threadId, artifactId, revision: site.visualId };
  const enabled = visible && isDesktopPresentation;
  const file = useQuery({
    ...inlineVisualQueryOptions({ threadId, visualId: site.visualId }),
    enabled: enabled && local,
  });
  const managed = useQuery({
    queryKey: ["account", "artifact", scope, threadId, artifactId, site.visualId],
    queryFn: async () => {
      const result = await ensureNativeApi().orchestration.artifact({
        ...target,
        action: granted ? "preview" : "export",
      });
      if (!result.html) throw new Error("Missing artifact");
      return { html: result.html, title: result.title };
    },
    enabled: enabled && !local && (granted || !!access?.signedIn),
    // The scope key already isolates accounts and revisions; keep rendered HTML warm across scrolls instead of refetching and retranspiling.
    gcTime: 5 * 60_000,
    staleTime: Infinity,
    retry: false,
  });
  return {
    target,
    preview: local ? file : { ...managed, data: managed.data?.html },
    title: local ? site.title : (managed.data?.title ?? site.title),
    local,
    granted,
    scope,
    signedIn: granted || !!access?.signedIn,
    ready: !!access,
  };
}
export type ArtifactPage = ReturnType<typeof useArtifactPage>;
