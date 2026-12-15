import { BROWSER_ANNOTATION_MAX_COMMENT_LENGTH, type ThreadId } from "@synara/contracts";
import { useEffect, useRef, useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { requestComposerFocus } from "~/composerFocusRequestStore";
import { useTranslation } from "~/i18n";
import {
  BROWSER_ANNOTATION_MAX_COUNT,
  type BrowserAnnotationDraft,
} from "~/lib/browserAnnotations";
import { ComposerSendArrowIcon } from "~/lib/icons";
import { cn, randomUUID } from "~/lib/utils";
import { HtmlFilePreview } from "../HtmlFilePreview";
import { Button } from "../ui/button";
import { ComposerPromptEditor, type ComposerPromptEditorHandle } from "../ComposerPromptEditor";
import { BrowserAnnotationChip } from "../chat/BrowserAnnotationChip";
import {
  COMPOSER_INPUT_SHELL_CLASS_NAME,
  COMPOSER_INPUT_SURFACE_CLASS_NAME,
  COMPOSER_EDITOR_PADDING_CLASS_NAME,
} from "../chat/composerPickerStyles";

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
  const pending = useRef(new Set<MessagePort>());
  const editor = useRef<ComposerPromptEditorHandle>(null);
  const [cursor, setCursor] = useState(0);
  const [elements, setElements] = useState<
    {
      annotation: Omit<BrowserAnnotationDraft, "ordinal">;
      box: { left: number; top: number; width: number; height: number };
    }[]
  >([]);
  const [comment, setComment] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    const ports = pending.current;
    if (!commenting) {
      setElements([]);
      setComment("");
      setCursor(0);
      setError(false);
    }
    return () => {
      for (const port of ports) port.close();
      ports.clear();
    };
  }, [commenting]);

  const remove = (selector: string) => {
    setElements((current) => current.filter((item) => item.annotation.selector !== selector));
    setError(false);
  };
  const select = (x: number, y: number) => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    // Keep rapid clicks independent, but bound outstanding ports if the document never replies.
    const ports = pending.current;
    if (ports.size >= BROWSER_ANNOTATION_MAX_COUNT) {
      const oldest = ports.values().next().value;
      if (oldest) {
        oldest.close();
        ports.delete(oldest);
      }
    }
    const { port1, port2 } = new MessageChannel();
    ports.add(port1);
    port1.addEventListener(
      "message",
      ({ data }) => {
        port1.close();
        if (
          !ports.delete(port1) ||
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
        const tabId = `artifact:${artifactId}`;
        const annotation = {
          id: randomUUID(),
          tabId,
          source: { url: `synara-${tabId}`, pageTitle: title },
          selector: data.selector,
          tagName: data.tagName,
          role: null,
          name: null,
          text: null,
          fingerprint: revision,
          comment: "",
          capturedAt: new Date().toISOString(),
        };
        setError(false);
        setElements((current) => {
          if (current.some((item) => item.annotation.selector === annotation.selector)) {
            return current.filter((item) => item.annotation.selector !== annotation.selector);
          }
          if (current.length >= BROWSER_ANNOTATION_MAX_COUNT) return current;
          return [...current, { annotation, box: { left, top, width, height } }];
        });
        editor.current?.focusAtEnd();
      },
      { once: true },
    );
    port1.start();
    target.postMessage({ type: "artifact-pick", x, y }, "*", [port2]);
  };
  const tooLong = comment.length > BROWSER_ANNOTATION_MAX_COMMENT_LENGTH;
  const canAdd = elements.length > 0 && !!comment.trim() && !tooLong;
  const add = () => {
    if (!canAdd) return;
    const added = useComposerDraftStore.getState().addBrowserAnnotations(
      threadId,
      elements.map(({ annotation }) => ({ ...annotation, comment: comment.trim() })),
      { atomic: true },
    );
    if (!added) {
      setError(true);
      return;
    }
    stopCommenting();
    requestComposerFocus(threadId);
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (commenting && e.key === "Escape" && !e.nativeEvent.isComposing) stopCommenting();
      }}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <HtmlFilePreview
          frameRef={frame}
          title={title}
          html={PICKER + html}
          truncated={false}
          reloadNonce={0}
        />
        {commenting && (
          <div className="absolute inset-0 overflow-hidden">
            <button
              type="button"
              className="absolute inset-0 size-full cursor-crosshair bg-transparent"
              aria-label={t("workspace:artifactPick")}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                select(e.clientX - rect.left, e.clientY - rect.top);
              }}
            />
            {elements.map(({ annotation, box }, index) => (
              <div
                key={annotation.id}
                aria-hidden="true"
                className="pointer-events-none absolute rounded-sm border-2 border-primary bg-primary/10"
                style={box}
              >
                <span className="absolute top-0 left-0 rounded-br bg-primary px-1 text-ui-xs text-primary-foreground">
                  {index + 1}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      {commenting && (
        // Reserve a stable area so the composer never blocks the next target or shifts picked boxes.
        <div className={cn(COMPOSER_INPUT_SHELL_CLASS_NAME, "m-2 h-28 max-h-[50%] shrink-0")}>
          <div
            className={cn(
              COMPOSER_INPUT_SURFACE_CLASS_NAME,
              COMPOSER_EDITOR_PADDING_CLASS_NAME,
              "flex h-full flex-col gap-1 overflow-auto px-2.5 py-2",
            )}
          >
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-ui-sm text-muted-foreground">
                {elements.length === 0 && t("workspace:artifactPick")}
                {elements.map(({ annotation }, index) => (
                  <BrowserAnnotationChip
                    key={annotation.id}
                    annotation={{ ...annotation, ordinal: index + 1 }}
                    className="shrink-0"
                    onRemove={() => remove(annotation.selector)}
                  />
                ))}
              </div>
              {elements.length === BROWSER_ANNOTATION_MAX_COUNT && (
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  {elements.length} / {BROWSER_ANNOTATION_MAX_COUNT}
                </span>
              )}
              <Button size="xs" variant="ghost" onClick={stopCommenting}>
                {t("common:form_cancel")}
              </Button>
            </div>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <ComposerPromptEditor
                  ref={editor}
                  value={comment}
                  cursor={cursor}
                  terminalContexts={[]}
                  disabled={false}
                  ariaLabel={t("workspace:artifactCommentHint")}
                  placeholder={t("workspace:artifactCommentHint")}
                  className="max-h-[2lh] min-h-[2lh]"
                  onRemoveTerminalContext={() => {}}
                  onPaste={() => {}}
                  onChange={(value, nextCursor) => {
                    setComment(value);
                    setCursor(nextCursor);
                  }}
                  onCommandKeyDown={(key, event) => {
                    if (key !== "Enter" || event.shiftKey || event.isComposing) return false;
                    add();
                    return true;
                  }}
                />
              </div>
              <Button
                variant="prominent"
                size="icon-xs"
                className="size-7 rounded-full sm:size-7"
                disabled={!canAdd}
                aria-label={t("workspace:artifactAdd")}
                title={t("workspace:artifactAdd")}
                onClick={add}
              >
                <ComposerSendArrowIcon
                  aria-hidden="true"
                  className="size-5 shrink-0 translate-y-px"
                />
              </Button>
            </div>
            {tooLong && (
              <span role="alert" className="text-ui-xs text-destructive">
                {comment.length} / {BROWSER_ANNOTATION_MAX_COMMENT_LENGTH}
              </span>
            )}
            {error && (
              <span role="alert" className="text-ui-xs text-destructive">
                {t("workspace:artifactCommentLimit")}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
