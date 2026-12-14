// FILE: PierreEditorPanes.tsx
// Purpose: Alternative editing surfaces when the native editor is disabled
//          and the editable diff, with the same props contract as the native
//          panes so the pane chrome does not change between flavors.
// Layer: Web editor UI (Pierre engine)
// Exports: PierreCodeEditorPane, PierreCodeDiffEditorPane, usePierreEditorSessionOptions

import { parseDiffFromFile } from "@pierre/diffs";
import type { EditorOptions } from "@pierre/diffs/edit";
import { File, FileDiff } from "@pierre/diffs/react";
import { normalizeLineEndings } from "@synara/shared/text";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import { buildDiffPanelUnsafeCSS, resolveDiffThemeName } from "~/lib/diffRendering";
import { CodeEditBoundary } from "./CodeEditBoundary";
import type { CodeDiffEditorPaneProps } from "./CodeDiffEditorPane";
import type { CodeEditorPaneProps } from "./CodeEditorPane";
import type { CodeEditHistoryControls, CodeEditHistoryState } from "./codeEditHistory";
import { useCodeEditorSaveKeyDownHandler } from "./editorSaveShortcut";
import {
  createCodeEditHistoryControls,
  readCodeEditHistoryState,
  type PierreEditor,
} from "./pierreEdit";

export function usePierreEditorSessionOptions(input: {
  onChange: (value: string) => void;
  onHistoryChange?: ((history: CodeEditHistoryState) => void) | undefined;
  historyControlsRef?: RefObject<CodeEditHistoryControls | null> | undefined;
}): EditorOptions<undefined> {
  const { onChange, onHistoryChange, historyControlsRef } = input;
  const onChangeRef = useRef(onChange);
  const onHistoryChangeRef = useRef(onHistoryChange);
  // Latest callbacks for the editor's events, published after each commit.
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onHistoryChangeRef.current = onHistoryChange;
  });
  const editorRef = useRef<PierreEditor | null>(null);
  // The availability last published; an attach starts over so its first state is sent.
  const previousHistoryRef = useRef<CodeEditHistoryState | undefined>(undefined);

  return useMemo(() => {
    const publishHistory = (editor: PierreEditor) => {
      const history = readCodeEditHistoryState(editor);
      const previousHistory = previousHistoryRef.current;
      // Most keystrokes change the buffer without changing toolbar availability.
      if (
        history.canUndo === previousHistory?.canUndo &&
        history.canRedo === previousHistory?.canRedo
      ) {
        return;
      }
      previousHistoryRef.current = history;
      onHistoryChangeRef.current?.(history);
    };
    return {
      onAttach: (editor: PierreEditor) => {
        editorRef.current = editor;
        previousHistoryRef.current = undefined;
        if (historyControlsRef) {
          historyControlsRef.current = createCodeEditHistoryControls(editor);
        }
        publishHistory(editor);
      },
      onChange: (file: { contents: string }) => {
        onChangeRef.current(file.contents);
        const editor = editorRef.current;
        if (editor) {
          publishHistory(editor);
        }
      },
    };
  }, [historyControlsRef]);
}

export function PierreCodeEditorPane(props: CodeEditorPaneProps) {
  // Pierre owns live edits: the file is re-read from the value only when the file or its
  // version changes, captured during render instead of through a ref.
  const cacheKey = `edit:${props.fileName}:${props.valueVersion}`;
  const [file, setFile] = useState(() => ({
    name: props.fileName,
    contents: props.value,
    cacheKey,
  }));
  if (file.cacheKey !== cacheKey) {
    setFile({ name: props.fileName, contents: props.value, cacheKey });
  }
  const editorOptions = usePierreEditorSessionOptions({
    onChange: props.onChange,
    onHistoryChange: props.onHistoryChange,
    historyControlsRef: props.historyControlsRef,
  });
  const options = useMemo(
    () => ({
      theme: resolveDiffThemeName(props.resolvedTheme),
      themeType: props.resolvedTheme,
      unsafeCSS: buildDiffPanelUnsafeCSS(props.resolvedTheme),
      disableFileHeader: true,
      overflow: "scroll" as const,
    }),
    [props.resolvedTheme],
  );

  const saveKeyDownHandler = useCodeEditorSaveKeyDownHandler(props.onSave);
  // Pierre owns live edits; only a reload or display change needs a React update.
  const content = useMemo(
    () => <File file={file} options={options} edit editorOptions={editorOptions} />,
    [file, options, editorOptions],
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-synara-code-editor=""
      onKeyDownCapture={saveKeyDownHandler}
    >
      <CodeEditBoundary>{content}</CodeEditBoundary>
    </div>
  );
}

export function PierreCodeDiffEditorPane(props: CodeDiffEditorPaneProps) {
  // The base revision carries no version of its own; count its changes here so
  // the parsed diff re-reads it when it moves.
  const [originalTracker, setOriginalTracker] = useState({
    contents: props.original,
    version: 0,
  });
  if (originalTracker.contents !== props.original) {
    setOriginalTracker({ contents: props.original, version: originalTracker.version + 1 });
  }
  const originalVersion = originalTracker.version;
  // A layout switch remounts FileDiff (below), and the remount must start from
  // the buffer as it is now, not from the snapshot parsed at the last load or
  // reload. Bump a parse generation whenever the layout changes so the memo
  // re-reads the current contents for the new instance.
  const layout = props.renderSideBySide ? "split" : "unified";
  const [parseGeneration, setParseGeneration] = useState({ layout, version: 0 });
  if (parseGeneration.layout !== layout) {
    setParseGeneration({ layout, version: parseGeneration.version + 1 });
  }
  // Pierre owns live edits: both buffers are re-read only when a version, the file or the
  // parse generation moves, captured during render instead of through refs.
  const parseKey = `${props.fileName}\0${originalVersion}\0${props.modifiedVersion}\0${parseGeneration.version}`;
  const [parseSource, setParseSource] = useState(() => ({
    key: parseKey,
    fileName: props.fileName,
    original: props.original,
    modified: props.modified,
    originalVersion,
    modifiedVersion: props.modifiedVersion,
    parseVersion: parseGeneration.version,
  }));
  if (parseSource.key !== parseKey) {
    setParseSource({
      key: parseKey,
      fileName: props.fileName,
      original: props.original,
      modified: props.modified,
      originalVersion,
      modifiedVersion: props.modifiedVersion,
      parseVersion: parseGeneration.version,
    });
  }
  const fileDiff = useMemo(
    () =>
      parseDiffFromFile(
        {
          name: parseSource.fileName,
          contents: normalizeLineEndings(parseSource.original),
          cacheKey: `diff-edit:${parseSource.fileName}:old:${parseSource.originalVersion}:${parseSource.parseVersion}`,
        },
        {
          name: parseSource.fileName,
          contents: normalizeLineEndings(parseSource.modified),
          cacheKey: `diff-edit:${parseSource.fileName}:new:${parseSource.modifiedVersion}:${parseSource.parseVersion}`,
        },
      ),
    [parseSource],
  );
  const editorOptions = usePierreEditorSessionOptions({
    onChange: props.onChange,
    onHistoryChange: props.onHistoryChange,
    historyControlsRef: props.historyControlsRef,
  });
  const options = useMemo(
    () => ({
      theme: resolveDiffThemeName(props.resolvedTheme),
      themeType: props.resolvedTheme,
      unsafeCSS: buildDiffPanelUnsafeCSS(props.resolvedTheme),
      diffStyle: props.renderSideBySide ? ("split" as const) : ("unified" as const),
      lineDiffType: "word" as const,
      disableFileHeader: true,
      overflow: "scroll" as const,
    }),
    [props.renderSideBySide, props.resolvedTheme],
  );
  const saveKeyDownHandler = useCodeEditorSaveKeyDownHandler(props.onSave);
  // Keep live edits inside Pierre; refresh React's view on reload, layout or theme changes.
  const content = useMemo(
    () => (
      <FileDiff
        key={layout}
        fileDiff={fileDiff}
        options={options}
        edit={!(props.readOnly ?? false)}
        editorOptions={editorOptions}
      />
    ),
    [layout, fileDiff, options, props.readOnly, editorOptions],
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-synara-code-editor=""
      onKeyDownCapture={saveKeyDownHandler}
    >
      <CodeEditBoundary>
        {/* diffStyle is effectively mount-time config on FileDiff, so a layout
            switch must remount the instance (same treatment as the diff panel). */}
        {content}
      </CodeEditBoundary>
    </div>
  );
}
