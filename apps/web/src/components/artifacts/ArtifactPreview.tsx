import { BROWSER_ANNOTATION_MAX_COMMENT_LENGTH, type ThreadId } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { requestComposerFocus } from "~/composerFocusRequestStore";
import { useTranslation } from "~/i18n";
import { cn, randomUUID } from "~/lib/utils";
import { HtmlFilePreview } from "../HtmlFilePreview";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

// The browser guest's Electron preload is unavailable in an opaque srcdoc.
// Ask for a structural locator only, over a one-shot port. Never read field
// values, page text or comments from the untrusted document.
const PICKER = `<script>
addEventListener("message", function(e) {
  if(e.source!==parent || e.data?.type!=="artifact-pick" || !e.ports[0]) return;
  let el=document.elementFromPoint(e.data.x,e.data.y);
  if(!el)return;
  const tagName=el.localName;
  const {left,top,width,height}=el.getBoundingClientRect();
  const parts=[];
  while(el && parts.length<40){
    let n=1;
    for(let s=el.previousElementSibling;s;s=s.previousElementSibling) if(s.localName===el.localName)n++;
    parts.unshift(el.localName+":nth-of-type("+n+")");
    el=el.parentElement;
  }
  e.ports[0].postMessage({tagName,selector:parts.join(" > "),left,top,width,height});
});
</script>`;

export function ArtifactPreview({
  threadId,
  artifactId,
  revision,
  title,
  html,
  commenting,
  stopCommenting,
}: {
  threadId: ThreadId;
  artifactId: string;
  revision: string;
  title: string;
  html: string;
  commenting: boolean;
  stopCommenting: () => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const pick = useRef<MessagePort | null>(null);
  const [element, setElement] = useState<{
    tagName: string;
    selector: string;
    box: { left: number; top: number; width: number; height: number };
    below: boolean;
  } | null>(null);
  const [comment, setComment] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!commenting) {
      setElement(null);
      setComment("");
      setError(false);
    }
    return () => pick.current?.close();
  }, [commenting]);

  const select = (x: number, y: number) => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    pick.current?.close();
    const { port1, port2 } = new MessageChannel();
    pick.current = port1;
    port1.addEventListener(
      "message",
      ({ data }) => {
        port1.close();
        if (
          pick.current !== port1 ||
          typeof data?.tagName !== "string" ||
          !/^[a-zA-Z0-9-]{1,64}$/.test(data.tagName) ||
          typeof data.selector !== "string" ||
          ![data.left, data.top, data.width, data.height].every(
            (value) => Number.isFinite(value) && Math.abs(value) < 100000,
          ) ||
          data.selector.length > 1024 ||
          !/^[a-zA-Z0-9:()> -]+$/.test(data.selector)
        )
          return;
        const { left, top, width, height } = data;
        setElement({
          selector: data.selector,
          tagName: data.tagName,
          box: { left, top, width, height },
          below: y < (frame.current?.clientHeight ?? 0) / 2,
        });
      },
      { once: true },
    );
    port1.start();
    target.postMessage({ type: "artifact-pick", x, y }, "*", [port2]);
  };
  const add = () => {
    if (!element || !comment.trim()) return;
    const tabId = `artifact:${artifactId}`;
    const added = useComposerDraftStore.getState().addBrowserAnnotation(threadId, {
      id: randomUUID(),
      tabId,
      source: { url: `synara-${tabId}`, pageTitle: title },
      selector: element.selector,
      tagName: element.tagName,
      role: null,
      name: null,
      text: null,
      fingerprint: revision,
      comment: comment.trim(),
      capturedAt: new Date().toISOString(),
    });
    if (!added) {
      setError(true);
      return;
    }
    stopCommenting();
    requestComposerFocus(threadId);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <HtmlFilePreview
        frameRef={frame}
        title={title}
        html={PICKER + html}
        truncated={false}
        reloadNonce={0}
      />
      {commenting && (
        <div
          className="absolute inset-0 overflow-hidden"
          onKeyDown={(e) => {
            if (e.key === "Escape") stopCommenting();
          }}
        >
          <button
            type="button"
            className="absolute inset-0 size-full cursor-crosshair bg-transparent"
            aria-label={t("workspace:artifactPick")}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              select(e.clientX - rect.left, e.clientY - rect.top);
            }}
          />
          {element && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute rounded-sm border-2 border-primary bg-primary/10"
              style={element.box}
            />
          )}
          <div
            className={cn(
              "absolute inset-x-3 flex max-h-[90%] flex-col gap-2 overflow-auto rounded-xl border border-border bg-popover p-3 text-ui-sm text-popover-foreground shadow-lg",
              !element && "pointer-events-none",
              element && !element.below ? "top-3" : "bottom-3",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              {element ? (
                <span className="min-w-0 truncate font-mono" title={element.selector}>
                  {element.selector.split(" > ").slice(-2).join(" > ")}
                </span>
              ) : (
                t("workspace:artifactPick")
              )}
              <Button
                className="pointer-events-auto"
                size="xs"
                variant="ghost"
                onClick={stopCommenting}
              >
                {t("common:form_cancel")}
              </Button>
            </div>
            {element && (
              <>
                <Textarea
                  autoFocus
                  size="sm"
                  maxLength={BROWSER_ANNOTATION_MAX_COMMENT_LENGTH}
                  placeholder={t("workspace:artifactCommentHint")}
                  aria-label={t("workspace:artifactCommentHint")}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                />
                {error && (
                  <span role="alert" className="text-destructive">
                    {t("workspace:artifactCommentLimit")}
                  </span>
                )}
                <Button size="xs" className="self-end" disabled={!comment.trim()} onClick={add}>
                  {t("workspace:artifactAdd")}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
