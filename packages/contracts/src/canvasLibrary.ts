import { Schema } from "effect";
import { ArtifactId } from "./artifact";
import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";
import {
  DesignFrame,
  DesignFrameHeight,
  DesignFrameId,
  DesignFramePutInput,
  DesignFrameStyle,
  DesignFrameWidth,
  DesignLayerAppliedEdit,
  DesignLayerEditReceipt,
  DesignLayerId,
  DesignLayersEditInput,
  DesignLayerTree,
  DesignViewport,
} from "./designCanvas";
import { InlineVisualActivityPayload } from "./inlineVisual";

export const CanvasId = DesignFrameId;
export const DESIGN_CANVAS_PRO_REQUIRED_CODE = "PRO_REQUIRED";
export const DESIGN_CANVAS_PRO_REQUIRED_MESSAGE = "Synara Design requires Synara Alto (Pro).";
export const CANVAS_DEFAULT_VIEWPORT: DesignViewport = { x: 64, y: 80, zoom: 0.5 };
export const CANVAS_MAX_PAGES = 32;
export const CANVAS_MAX_COMMENT_THREADS = 200;
export const CANVAS_MAX_COMMENT_MESSAGES = 50;
export const CANVAS_MAX_COMMENT_LENGTH = 4000;
const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const Coordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: -1_000_000, maximum: 1_000_000 }),
);
const CommentText = TrimmedNonEmptyString.check(Schema.isMaxLength(CANVAS_MAX_COMMENT_LENGTH));

export const CanvasCommentAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: ThreadId }),
]);
export type CanvasCommentAuthor = typeof CanvasCommentAuthor.Type;
export const CanvasCommentMessage = Schema.Struct({
  id: CanvasId,
  author: CanvasCommentAuthor,
  text: CommentText,
  createdAt: Schema.String,
  editedAt: Schema.optional(Schema.String),
});
export type CanvasCommentMessage = typeof CanvasCommentMessage.Type;
export const CanvasCommentThread = Schema.Struct({
  id: CanvasId,
  frameId: DesignFrameId,
  layerId: Schema.NullOr(DesignLayerId),
  x: Coordinate,
  y: Coordinate,
  status: Schema.Literals(["open", "resolved"]),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  messages: Schema.Array(CanvasCommentMessage).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CANVAS_MAX_COMMENT_MESSAGES),
  ),
  readAt: Schema.optional(Schema.String),
});
export type CanvasCommentThread = typeof CanvasCommentThread.Type;

export const CanvasExportFormat = Schema.Literals(["png", "jpg", "webp", "avif", "pdf"]);
export type CanvasExportFormat = typeof CanvasExportFormat.Type;
export const CanvasExportEntry = Schema.Struct({
  format: CanvasExportFormat,
  scale: Schema.String.check(Schema.isPattern(/^(?:\d+(?:\.\d+)?|\.\d+)(?:x|w|h|p)$/)),
  suffix: Schema.String.check(Schema.isMaxLength(60)),
  quality: Schema.optional(Schema.Literals(["high", "medium", "low"])),
});
export type CanvasExportEntry = typeof CanvasExportEntry.Type;
export const CanvasExportKey = Schema.String.check(
  Schema.isPattern(
    /^(?:frame:[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}|layer:[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}:[a-zA-Z0-9][a-zA-Z0-9_-]{0,79})$/,
  ),
);
const CanvasExportEntries = Schema.Array(CanvasExportEntry).check(Schema.isMaxLength(20));

/** A stored page keeps any key of the same shape, so a newer client's icon never makes the work unreadable (default icon shown). */
export const CANVAS_PAGE_ICONS = [
  "pen",
  "bezier",
  "image",
  "table",
  "slides",
  "plan",
  "swatch",
  "bar-chart",
  "line-chart",
  "pie-chart",
  "phone",
  "dashboard",
  "components",
  "sparkle",
  "archive",
] as const;
export const CanvasPageIcon = Schema.Literals(CANVAS_PAGE_ICONS);
export type CanvasPageIcon = typeof CanvasPageIcon.Type;
const StoredPageIcon = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/));
export const CanvasPageColor = Schema.String.check(
  Schema.isPattern(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/),
);
export type CanvasPageColor = typeof CanvasPageColor.Type;

export const CanvasPage = Schema.Struct({
  id: CanvasId,
  title: Title,
  viewport: DesignViewport,
  frames: Schema.Array(DesignFrame).check(Schema.isMaxLength(48)),
  comments: Schema.Array(CanvasCommentThread).check(Schema.isMaxLength(CANVAS_MAX_COMMENT_THREADS)),
  exportSettings: Schema.optional(Schema.Record(CanvasExportKey, CanvasExportEntries)),
  icon: Schema.optional(StoredPageIcon),
  color: Schema.optional(CanvasPageColor),
});
export type CanvasPage = typeof CanvasPage.Type;
export const CANVAS_MAX_PAGE_DIVIDERS = CANVAS_MAX_PAGES;
export const CanvasPageDivider = Schema.Struct({
  id: CanvasId,
  beforePageId: Schema.NullOr(CanvasId),
});
export type CanvasPageDivider = typeof CanvasPageDivider.Type;
export const CanvasWorkCover = Schema.Struct({ pageId: CanvasId, frameId: DesignFrameId });
export type CanvasWorkCover = typeof CanvasWorkCover.Type;
export const CanvasImageMimeType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
export const CANVAS_MAX_ASSET_BYTES = 2_097_152;
const AssetData = Schema.String.check(
  Schema.isMaxLength(2_796_204),
  Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
);
const AssetSha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const AssetFields = {
  id: CanvasId,
  name: Title,
  mimeType: Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/gif", "font/woff2"]),
  sizeBytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: CANVAS_MAX_ASSET_BYTES })),
  width: Schema.optional(Schema.Int),
  height: Schema.optional(Schema.Int),
  font: Schema.optional(
    Schema.Struct({
      family: Title,
      weight: Schema.String.check(Schema.isPattern(/^\d{3}(?: \d{3})?$/)),
      style: Schema.Literals(["normal", "italic"]),
      unicodeRange: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
    }),
  ),
};
export const CanvasAssetUpload = Schema.Struct({ ...AssetFields, data: AssetData });
export type CanvasAssetUpload = typeof CanvasAssetUpload.Type;
export const CanvasAsset = Schema.Struct({ ...AssetFields, sha256: AssetSha256 });
export type CanvasAsset = typeof CanvasAsset.Type;
export const CanvasAssetInput = Schema.Struct({ workId: CanvasId, assetId: CanvasId });
export type CanvasAssetInput = typeof CanvasAssetInput.Type;
export const CanvasAssetData = Schema.Struct({
  assetId: CanvasId,
  sha256: AssetSha256,
  mimeType: AssetFields.mimeType,
  data: AssetData,
});
export type CanvasAssetData = typeof CanvasAssetData.Type;
export const CanvasClipboardAssetSource = Schema.Struct({
  workId: CanvasId,
  assets: Schema.Array(Schema.Struct({ id: CanvasId, sha256: AssetSha256 })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(192),
  ),
});
export type CanvasClipboardAssetSource = typeof CanvasClipboardAssetSource.Type;
export const CanvasCopyAssetsInput = Schema.Struct({
  source: CanvasClipboardAssetSource,
  workId: CanvasId,
});
export type CanvasCopyAssetsInput = typeof CanvasCopyAssetsInput.Type;
const ResourceFields = {
  id: CanvasId,
  title: Title,
  folderId: Schema.NullOr(CanvasId),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  archivedAt: Schema.NullOr(Schema.String),
};
export const CanvasWork = Schema.Struct({
  ...ResourceFields,
  version: Schema.Literal(3),
  kind: Schema.Literal("work"),
  projectId: Schema.NullOr(ProjectId),
  readOnly: Schema.optional(Schema.Boolean),
  assets: Schema.optional(Schema.Array(CanvasAsset).check(Schema.isMaxLength(192))),
  pages: Schema.Array(CanvasPage).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CANVAS_MAX_PAGES),
  ),
  chats: Schema.Array(
    Schema.Struct({ threadId: ThreadId, pageId: CanvasId, usedAt: Schema.String }),
  ).check(Schema.isMaxLength(200)),
  dividers: Schema.optional(
    Schema.Array(CanvasPageDivider).check(Schema.isMaxLength(CANVAS_MAX_PAGE_DIVIDERS)),
  ),
  cover: Schema.optional(CanvasWorkCover),
});
export type CanvasWork = typeof CanvasWork.Type;
export const CanvasCopyAssetsResult = Schema.Struct({
  work: CanvasWork,
  mapped: Schema.Array(Schema.Struct({ source: CanvasAsset, destination: CanvasAsset })),
});
export type CanvasCopyAssetsResult = typeof CanvasCopyAssetsResult.Type;
export const CanvasFolder = Schema.Struct({
  ...ResourceFields,
  version: Schema.Literal(2),
  kind: Schema.Literal("folder"),
});
export type CanvasFolder = typeof CanvasFolder.Type;
export const CanvasResource = Schema.Union([CanvasWork, CanvasFolder]);
export type CanvasResource = typeof CanvasResource.Type;
export const CanvasFramePreview = Schema.Struct({
  layers: DesignLayerTree,
  style: Schema.String,
  width: DesignFrameWidth,
  height: DesignFrameHeight,
});
export type CanvasFramePreview = typeof CanvasFramePreview.Type;
export const CanvasWorkSummary = Schema.Struct({
  ...ResourceFields,
  kind: Schema.Literal("work"),
  projectId: Schema.NullOr(ProjectId),
  pageCount: Schema.Int,
  frameCount: Schema.Int,
  preview: Schema.NullOr(CanvasFramePreview),
  previewAssets: Schema.optional(Schema.Array(CanvasAsset).check(Schema.isMaxLength(192))),
});
export type CanvasWorkSummary = typeof CanvasWorkSummary.Type;
export const CanvasListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  folderId: Schema.optional(Schema.NullOr(CanvasId)),
  archived: Schema.optional(Schema.Boolean),
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type CanvasListInput = typeof CanvasListInput.Type;
export const CanvasListResult = Schema.Struct({
  works: Schema.Array(CanvasWorkSummary),
  folders: Schema.Array(CanvasFolder),
  unavailableIds: Schema.Array(Schema.String),
  total: Schema.Int,
});
export type CanvasListResult = typeof CanvasListResult.Type;
const ChatMediaFields = {
  threadId: ThreadId,
  threadTitle: Schema.String,
  updatedAt: IsoDateTime,
};
export const CanvasArtifactItem = Schema.Struct({
  ...ChatMediaFields,
  kind: Schema.Literal("artifact"),
  id: ArtifactId,
  visual: InlineVisualActivityPayload,
});
export type CanvasArtifactItem = typeof CanvasArtifactItem.Type;
export const CanvasAttachmentItem = Schema.Struct({
  ...ChatMediaFields,
  kind: Schema.Literals(["image", "pdf"]),
  id: TrimmedNonEmptyString,
  title: Schema.String,
});
export type CanvasAttachmentItem = typeof CanvasAttachmentItem.Type;
export const CanvasMediaItem = Schema.Union([CanvasArtifactItem, CanvasAttachmentItem]);
export type CanvasMediaItem = typeof CanvasMediaItem.Type;
export const CanvasMediaKind = Schema.Literals(["artifact", "image", "pdf"]);
export type CanvasMediaKind = typeof CanvasMediaKind.Type;
/** Without a kind the list also holds canvas works, newest first across every kind. */
export const CanvasLibraryItemsInput = Schema.Struct({
  kind: Schema.optional(CanvasMediaKind),
  search: CanvasListInput.fields.search,
  offset: CanvasListInput.fields.offset,
  limit: CanvasListInput.fields.limit,
});
export type CanvasLibraryItemsInput = typeof CanvasLibraryItemsInput.Type;
export const CanvasLibraryItem = Schema.Union([CanvasWorkSummary, CanvasMediaItem]);
export type CanvasLibraryItem = typeof CanvasLibraryItem.Type;
export const CanvasLibraryItemsResult = Schema.Struct({
  items: Schema.Array(CanvasLibraryItem),
  total: Schema.Int,
  unavailableIds: Schema.Array(Schema.String),
});
export type CanvasLibraryItemsResult = typeof CanvasLibraryItemsResult.Type;
export const CanvasWorkInput = Schema.Struct({ workId: CanvasId });
export type CanvasWorkInput = typeof CanvasWorkInput.Type;
export const CanvasPageInput = Schema.Struct({ workId: CanvasId, pageId: CanvasId });
export type CanvasPageInput = typeof CanvasPageInput.Type;
export const CanvasCreateInput = Schema.Struct({
  id: CanvasId,
  title: Title,
  folderId: Schema.optional(Schema.NullOr(CanvasId)),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
});
export type CanvasCreateInput = typeof CanvasCreateInput.Type;
export const CanvasResourceUpdateInput = Schema.Struct({
  id: CanvasId,
  title: Schema.optional(Title),
  folderId: Schema.optional(Schema.NullOr(CanvasId)),
  archived: Schema.optional(Schema.Boolean),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  cover: Schema.optional(Schema.NullOr(CanvasWorkCover)),
});
export type CanvasResourceUpdateInput = typeof CanvasResourceUpdateInput.Type;
export const CanvasDuplicateInput = Schema.Struct({ workId: CanvasId, id: CanvasId, title: Title });
export type CanvasDuplicateInput = typeof CanvasDuplicateInput.Type;
export const CanvasPageChangeInput = Schema.Struct({
  workId: CanvasId,
  operation: Schema.Union([
    Schema.Struct({ type: Schema.Literal("create"), id: CanvasId, title: Title }),
    Schema.Struct({ type: Schema.Literal("rename"), id: CanvasId, title: Title }),
    Schema.Struct({ type: Schema.Literal("delete"), id: CanvasId }),
    Schema.Struct({
      type: Schema.Literal("move"),
      id: CanvasId,
      beforeId: Schema.NullOr(CanvasId),
    }),
    Schema.Struct({
      type: Schema.Literal("set_icon"),
      id: CanvasId,
      icon: Schema.NullOr(CanvasPageIcon),
    }),
    Schema.Struct({
      type: Schema.Literal("set_color"),
      id: CanvasId,
      color: Schema.NullOr(CanvasPageColor),
    }),
    Schema.Struct({
      type: Schema.Literal("add_divider"),
      id: CanvasId,
      beforeId: Schema.NullOr(CanvasId),
    }),
    Schema.Struct({ type: Schema.Literal("delete_divider"), id: CanvasId }),
  ]),
});
export type CanvasPageChangeInput = typeof CanvasPageChangeInput.Type;
export const CanvasBindChatInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  threadId: ThreadId,
});
export type CanvasBindChatInput = typeof CanvasBindChatInput.Type;
export const CanvasFrameLayoutPatch = Schema.Struct({
  id: DesignFrameId,
  x: Schema.optional(Coordinate),
  y: Schema.optional(Coordinate),
  width: Schema.optional(DesignFrameWidth),
  height: Schema.optional(DesignFrameHeight),
  title: Schema.optional(Title),
  remove: Schema.optional(Schema.Boolean),
  hidden: Schema.optional(Schema.Boolean),
  locked: Schema.optional(Schema.Boolean),
});
export type CanvasFrameLayoutPatch = typeof CanvasFrameLayoutPatch.Type;
export const CanvasPageLayoutInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  viewport: Schema.optional(DesignViewport),
  frames: Schema.optional(Schema.Array(CanvasFrameLayoutPatch).check(Schema.isMaxLength(48))),
  order: Schema.optional(Schema.Array(DesignFrameId).check(Schema.isMaxLength(48))),
  exportSettings: Schema.optional(
    Schema.Array(
      Schema.Struct({ key: CanvasExportKey, entries: Schema.NullOr(CanvasExportEntries) }),
    ).check(Schema.isMaxLength(200)),
  ),
});
export type CanvasPageLayoutInput = typeof CanvasPageLayoutInput.Type;
export const CanvasPutFrameInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  frame: DesignFramePutInput,
});
export type CanvasPutFrameInput = typeof CanvasPutFrameInput.Type;
export const CanvasEditLayersInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  edit: DesignLayersEditInput,
});
export type CanvasEditLayersInput = typeof CanvasEditLayersInput.Type;
export const CanvasRestoreFramesInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  frames: Schema.Array(DesignFrame).check(Schema.isMaxLength(48)),
  removeFrameIds: Schema.Array(DesignFrameId).check(Schema.isMaxLength(48)),
  comments: Schema.optional(
    Schema.Array(CanvasCommentThread).check(Schema.isMaxLength(CANVAS_MAX_COMMENT_THREADS)),
  ),
});
export type CanvasRestoreFramesInput = typeof CanvasRestoreFramesInput.Type;
export const CanvasEditResult = Schema.Struct({
  work: CanvasWork,
  createdNodeIds: Schema.Array(DesignLayerId),
  dropped: Schema.Array(Schema.String),
});
export type CanvasEditResult = typeof CanvasEditResult.Type;

export const CanvasCommentChangeInput = Schema.Struct({
  workId: CanvasId,
  pageId: CanvasId,
  operation: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("create"),
      threadId: CanvasId,
      messageId: CanvasId,
      frameId: DesignFrameId,
      layerId: Schema.NullOr(DesignLayerId),
      x: Coordinate,
      y: Coordinate,
      text: CommentText,
    }),
    Schema.Struct({
      type: Schema.Literal("reply"),
      threadId: CanvasId,
      messageId: CanvasId,
      text: CommentText,
    }),
    Schema.Struct({
      type: Schema.Literal("set_status"),
      threadId: CanvasId,
      status: Schema.Literals(["open", "resolved"]),
    }),
    Schema.Struct({
      type: Schema.Literal("move"),
      threadId: CanvasId,
      x: Coordinate,
      y: Coordinate,
    }),
    Schema.Struct({ type: Schema.Literal("delete"), threadId: CanvasId }),
    Schema.Struct({
      type: Schema.Literal("edit_message"),
      threadId: CanvasId,
      messageId: CanvasId,
      text: CommentText,
    }),
    Schema.Struct({
      type: Schema.Literal("delete_message"),
      threadId: CanvasId,
      messageId: CanvasId,
    }),
    Schema.Struct({ type: Schema.Literal("mark_read"), threadId: CanvasId }),
  ]),
});
export type CanvasCommentChangeInput = typeof CanvasCommentChangeInput.Type;

export const CanvasImportImageInput = Schema.Struct({
  workId: CanvasId,
  assetId: CanvasId,
  name: Title,
  mimeType: CanvasImageMimeType,
  data: AssetData,
});
export type CanvasImportImageInput = typeof CanvasImportImageInput.Type;

export const CanvasFontFamily = Schema.Struct({
  family: Schema.String,
  category: Schema.String,
  weights: Schema.Array(Schema.Int),
  italic: Schema.Boolean,
  variable: Schema.Boolean,
});
export type CanvasFontFamily = typeof CanvasFontFamily.Type;
export const CanvasFontCatalog = Schema.Struct({
  families: Schema.Array(CanvasFontFamily),
  available: Schema.Boolean,
});
export type CanvasFontCatalog = typeof CanvasFontCatalog.Type;
export const CanvasAddFontInput = Schema.Struct({
  workId: CanvasId,
  family: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
});
export type CanvasAddFontInput = typeof CanvasAddFontInput.Type;

export const CANVAS_TURN_ACTIVITY_KIND = "canvas.turn";
export const CanvasTurnActivityPayload = Schema.Struct({
  workId: CanvasId,
  workTitle: Schema.String,
  pageId: CanvasId,
});
export type CanvasTurnActivityPayload = typeof CanvasTurnActivityPayload.Type;

export const CanvasTurnActivity = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.String,
  workId: CanvasId,
  workTitle: Title,
  pageId: CanvasId,
  pageTitle: Title,
  createdFrameIds: Schema.Array(DesignFrameId),
  updatedFrameIds: Schema.Array(DesignFrameId),
  firstFrameId: Schema.NullOr(DesignFrameId),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  restorable: Schema.Boolean,
  restoredAt: Schema.NullOr(Schema.String),
});
export type CanvasTurnActivity = typeof CanvasTurnActivity.Type;
export const CanvasTurnActivityInput = Schema.Struct({ threadId: ThreadId });
export type CanvasTurnActivityInput = typeof CanvasTurnActivityInput.Type;
export const CanvasTurnActivityResult = Schema.Struct({
  activities: Schema.Array(CanvasTurnActivity),
});
export type CanvasTurnActivityResult = typeof CanvasTurnActivityResult.Type;
export const CanvasRestoreTurnInput = Schema.Struct({
  workId: CanvasId,
  threadId: ThreadId,
  turnId: Schema.String,
});
export type CanvasRestoreTurnInput = typeof CanvasRestoreTurnInput.Type;

export const CanvasFrameDelta = Schema.Struct({
  operations: Schema.Array(DesignLayerAppliedEdit).check(Schema.isMaxLength(100)),
  style: Schema.optional(DesignFrameStyle),
  lastLayerEdit: DesignLayerEditReceipt,
});
export type CanvasFrameDelta = typeof CanvasFrameDelta.Type;

export const CanvasChangedEvent = Schema.Struct({
  type: Schema.Literal("changed"),
  scope: Schema.optional(Schema.Literals(["library", "work"])),
  workId: Schema.optional(CanvasId),
  updatedAt: Schema.optional(Schema.String),
  previousUpdatedAt: Schema.optional(Schema.String),
  pageId: Schema.optional(CanvasId),
  frameId: Schema.optional(DesignFrameId),
  revision: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  mutationId: Schema.optional(DesignFrameId),
  delta: Schema.optional(CanvasFrameDelta),
});
export type CanvasChangedEvent = typeof CanvasChangedEvent.Type;

export const CanvasAgentActivityKind = Schema.Literals(["read", "write", "edit", "delete"]);
export type CanvasAgentActivityKind = typeof CanvasAgentActivityKind.Type;
export const CANVAS_ACTIVITY_MAX_LAYERS = 200;
export const CANVAS_MEASURE_MAX_LAYERS = 3000;
export const CANVAS_MEASURE_MAX_STYLED_LAYERS = 20;

export const CanvasStreamEvent = Schema.Union([
  CanvasChangedEvent,
  Schema.Struct({
    type: Schema.Literal("activity"),
    workId: CanvasId,
    pageId: CanvasId,
    frameIds: Schema.Array(DesignFrameId),
    threadId: ThreadId,
    expiresAt: Schema.String,
    kind: Schema.optional(CanvasAgentActivityKind),
    layerIds: Schema.optional(
      Schema.Record(
        DesignFrameId,
        Schema.Array(DesignLayerId).check(Schema.isMaxLength(CANVAS_ACTIVITY_MAX_LAYERS)),
      ),
    ),
    ended: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("render"),
    requestId: CanvasId,
    workId: CanvasId,
    pageId: CanvasId,
    frameId: Schema.NullOr(DesignFrameId),
    maxSide: Schema.Int.check(Schema.isBetween({ minimum: 64, maximum: 4096 })),
    layerId: Schema.optional(DesignLayerId),
    scale: Schema.optional(Schema.Literals([1, 2])),
    measure: Schema.optional(
      Schema.Struct({
        layerIds: Schema.Array(DesignLayerId).check(Schema.isMaxLength(CANVAS_MEASURE_MAX_LAYERS)),
        styles: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
]);
export type CanvasStreamEvent = typeof CanvasStreamEvent.Type;

export const CanvasMeasuredLayer = Schema.Struct({
  id: DesignLayerId,
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  styles: Schema.optional(
    Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(2000))),
  ),
});
export type CanvasMeasuredLayer = typeof CanvasMeasuredLayer.Type;

export const CanvasSubmitRenderInput = Schema.Struct({
  requestId: CanvasId,
  result: Schema.Union([
    Schema.Struct({
      png: Schema.String.check(
        Schema.isMaxLength(8_000_000),
        Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/),
      ),
      width: Schema.Int,
      height: Schema.Int,
    }),
    Schema.Struct({ error: Schema.String.check(Schema.isMaxLength(500)) }),
    Schema.Struct({
      layers: Schema.Array(CanvasMeasuredLayer).check(
        Schema.isMaxLength(CANVAS_MEASURE_MAX_LAYERS),
      ),
    }),
  ]),
});
export type CanvasSubmitRenderInput = typeof CanvasSubmitRenderInput.Type;
export const CanvasSubmitRenderResult = Schema.Struct({ accepted: Schema.Boolean });
export type CanvasSubmitRenderResult = typeof CanvasSubmitRenderResult.Type;

export const CanvasChatSelectionInput = Schema.Struct({
  threadId: ThreadId,
  workId: CanvasId,
  pageId: CanvasId,
  items: Schema.Array(
    Schema.Struct({ frameId: DesignFrameId, layerId: Schema.NullOr(DesignLayerId) }),
  ).check(Schema.isMaxLength(50)),
});
export type CanvasChatSelectionInput = typeof CanvasChatSelectionInput.Type;
