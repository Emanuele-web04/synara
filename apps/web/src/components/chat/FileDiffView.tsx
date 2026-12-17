import {
  FileDiff,
  type FileDiffMetadata,
  type FileDiffProps,
  Virtualizer,
} from "@pierre/diffs/react";
import { type ReactNode } from "react";

import { buildDiffPanelUnsafeCSS, resolveDiffThemeName } from "~/lib/diffRendering";
import { cn } from "~/lib/utils";
import { FileDiffHeader } from "./FileDiffHeader";

const DIFF_VIRTUALIZER_CONFIG = {
  overscrollSize: 400,
  intersectionObserverMargin: 600,
};

export function FileDiffSurface(props: { className?: string; children: ReactNode }) {
  return (
    <Virtualizer
      className={cn("diff-render-surface", props.className)}
      config={DIFF_VIRTUALIZER_CONFIG}
    >
      {props.children}
    </Virtualizer>
  );
}

type FileDiffCardOptions = NonNullable<FileDiffProps<unknown>["options"]>;

export type DiffLineClickProps = Parameters<NonNullable<FileDiffCardOptions["onLineClick"]>>[0];

export function FileDiffCard(props: {
  fileDiff: FileDiffMetadata;
  theme: "light" | "dark";
  diffStyle?: "unified" | "split";
  overflow?: "scroll" | "wrap";
  collapsed?: boolean;
  renderHeaderTrailing?: () => ReactNode;
  onLineClick?: ((line: DiffLineClickProps) => void) | undefined;
}) {
  return (
    <FileDiff
      fileDiff={props.fileDiff}
      options={{
        diffStyle: props.diffStyle ?? "unified",
        lineDiffType: "word",
        overflow: props.overflow ?? "scroll",
        theme: resolveDiffThemeName(props.theme),
        themeType: props.theme,
        unsafeCSS: buildDiffPanelUnsafeCSS(props.theme),
        ...(props.collapsed !== undefined ? { collapsed: props.collapsed } : {}),
        ...(props.onLineClick ? { onLineClick: props.onLineClick } : {}),
      }}
      renderCustomHeader={(fileDiff) => (
        <FileDiffHeader
          fileDiff={fileDiff}
          theme={props.theme}
          trailing={props.renderHeaderTrailing?.()}
        />
      )}
    />
  );
}

/**
 * The patch body without the library's file header. Callers that render many files
 * in one scroll surface draw their own sticky header and use this for the rows, so a
 * pinned header can never leave the same file's rows painted above it.
 */
export function FileDiffBody(props: {
  fileDiff: FileDiffMetadata;
  theme: "light" | "dark";
  diffStyle?: "unified" | "split";
  overflow?: "scroll" | "wrap";
  onLineClick?: ((line: DiffLineClickProps) => void) | undefined;
}) {
  return (
    <FileDiff
      fileDiff={props.fileDiff}
      options={{
        diffStyle: props.diffStyle ?? "unified",
        lineDiffType: "word",
        overflow: props.overflow ?? "scroll",
        theme: resolveDiffThemeName(props.theme),
        themeType: props.theme,
        unsafeCSS: buildDiffPanelUnsafeCSS(props.theme),
        disableFileHeader: true,
        ...(props.onLineClick ? { onLineClick: props.onLineClick } : {}),
      }}
    />
  );
}
