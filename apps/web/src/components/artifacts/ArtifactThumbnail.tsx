import { isDesktopPresentation } from "~/lib/hosts/workspacePresentation";
import { GlobeIcon } from "~/lib/icons";
import { HtmlFilePreview } from "../HtmlFilePreview";

export function ArtifactThumbnail({ title, html }: { title: string; html: string | undefined }) {
  if (!html || !isDesktopPresentation)
    return (
      <div className="absolute inset-0 grid place-items-center text-muted-foreground">
        <GlobeIcon className="size-6" />
      </div>
    );
  return (
    <div
      inert
      aria-hidden="true"
      className="pointer-events-none absolute start-0 top-0 flex h-[300%] w-[300%] origin-top-left scale-[0.333333] flex-col rtl:origin-top-right"
    >
      <HtmlFilePreview title={title} html={html} truncated={false} reloadNonce={0} />
    </div>
  );
}
