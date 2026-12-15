// FILE: BrowserTabStrip.tsx
// Purpose: Horizontal tab strip for the in-app browser panel (tab pills, new-tab button,
// chrome status chip). Owns only presentation + keeping the active tab scrolled into view.
// Layer: Web UI component
// Depends on: BrowserPanel.logic chrome styles/status, contracts BrowserTabState

import { useLayoutEffect, useRef } from "react";
import type { BrowserTabState } from "@synara/contracts";
import { isBlankBrowserTabUrl } from "@synara/shared/browserSession";

import { GlobeIcon, PlusIcon, XIcon } from "~/lib/icons";
import { scrollTabIntoView } from "~/lib/tabStrip";
import { cn } from "~/lib/utils";

import {
  BROWSER_CHROME_CONTROL_CLASS_NAME,
  BROWSER_CHROME_CONTROL_FILLED_CLASS_NAME,
  type BrowserChromeStatus,
} from "./BrowserPanel.logic";
import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { useHorizontalWheelScroll } from "./chat/chatHeaderControls";
import { useTranslation } from "~/i18n";

export interface BrowserTabStripProps {
  tabs: readonly BrowserTabState[];
  activeTabId: string | null;
  status: BrowserChromeStatus | null;
  // Extend the frameless window drag region across the strip's empty space so the panel
  // is easy to grab; interactive children stay no-drag via global CSS (`.drag-region button`).
  dragRegion: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCreateTab: () => void;
}

export function BrowserTabStrip(props: BrowserTabStripProps) {
  const { t } = useTranslation();

  const { activeTabId, onCloseTab, onCreateTab, onSelectTab } = props;
  const stripRef = useRef<HTMLDivElement>(null);
  useHorizontalWheelScroll(stripRef);

  // A tab created/selected past the visible edge ("New tab" appends at the end) must come
  // into view or the action looks like it did nothing.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || activeTabId === null) {
      return;
    }
    const activeTabElement = strip.querySelector<HTMLElement>('[data-browser-tab-active="true"]');
    if (activeTabElement) {
      scrollTabIntoView(strip, activeTabElement);
    }
  }, [activeTabId]);

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 border-b border-border px-2 py-1",
        props.dragRegion && "drag-region",
      )}
    >
      <div
        ref={stripRef}
        data-testid="browser-tab-strip"
        className="flex min-w-0 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-contain"
      >
        {props.tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const tabIsBlank = isBlankBrowserTabUrl(tab);
          return (
            // Pointer-only middle-click close; the tab's buttons carry the keyboard path.
            <div
              key={tab.id}
              role="presentation"
              data-browser-tab-active={isActive ? "true" : undefined}
              onMouseDown={(event) => {
                // Suppress middle-button autoscroll/paste before auxclick closes the tab.
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                event.stopPropagation();
                onCloseTab(tab.id);
              }}
              className={cn(
                BROWSER_CHROME_CONTROL_CLASS_NAME,
                "group flex h-7 min-w-0 max-w-[12rem] shrink-0 items-center pr-0.5 text-left text-ui transition-colors [-webkit-app-region:no-drag]",
                isActive
                  ? cn(BROWSER_CHROME_CONTROL_FILLED_CLASS_NAME, "text-foreground")
                  : "border-transparent text-muted-foreground hover:border-border hover:bg-background/40 hover:text-foreground",
                tab.status === "suspended" && !tabIsBlank ? "opacity-75" : "",
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch rounded-md pl-2 pr-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring/60 focus-visible:ring-inset"
                title={tab.title || t("computer:panel_untitled")}
                onClick={() => onSelectTab(tab.id)}
              >
                {tab.faviconUrl ? (
                  <img alt="" src={tab.faviconUrl} className="size-3 shrink-0 rounded-xs" />
                ) : (
                  <GlobeIcon className="size-3 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{tab.title || t("computer:panel_untitled")}</span>
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-chip"
                className="rounded-md text-[var(--color-text-foreground-tertiary)] hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <XIcon className="size-3" />
                <span className="sr-only">{t("computer:panel_closeTab")}</span>
              </Button>
            </div>
          );
        })}
      </div>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-chip"
              className="text-muted-foreground hover:text-foreground"
              aria-label={t("computer:panel_newTab")}
              onClick={onCreateTab}
            />
          }
        >
          <PlusIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup>{t("computer:panel_newTab")}</TooltipPopup>
      </Tooltip>
      {props.status ? (
        <div
          className={cn(
            "ml-auto max-w-[13rem] shrink-0 truncate rounded-full border px-2.5 py-1 text-ui-sm leading-none sm:max-w-[16rem]",
            props.status.tone === "error"
              ? "border-destructive/25 bg-destructive/8 text-destructive"
              : "border-border bg-background/80 text-muted-foreground",
          )}
          title={props.status.label}
        >
          {props.status.label}
        </div>
      ) : null}
    </div>
  );
}
