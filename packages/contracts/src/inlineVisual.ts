import { Schema } from "effect";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";

export const INLINE_VISUAL_TOOL_NAME = "synara_show_visual";
export const INLINE_VISUAL_ACTIVITY_KIND = "visual.shown";

/** Kept well under the 1 MiB gateway request limit, since JSON escaping can double HTML. */
export const INLINE_VISUAL_MAX_HTML_BYTES = 256 * 1024;
export const INLINE_VISUAL_MAX_TITLE_LENGTH = 120;
export const INLINE_VISUAL_MIN_HEIGHT = 80;
export const INLINE_VISUAL_MAX_HEIGHT = 1600;
export const INLINE_VISUAL_DEFAULT_HEIGHT = 320;

export const InlineVisualId = Schema.String.check(Schema.isPattern(/^vis_[0-9a-f]{32}$/));
export type InlineVisualId = typeof InlineVisualId.Type;

export const InlineVisualFormat = Schema.Literals(["components", "html", "website", "artifact"]);
export type InlineVisualFormat = typeof InlineVisualFormat.Type;

export const InlineVisualActivityPayload = Schema.Struct({
  visualId: InlineVisualId,
  format: Schema.optional(InlineVisualFormat),
  artifactId: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/))),
  artifactOwnerScope: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  shareRequested: Schema.optional(Schema.Boolean),
  converted: Schema.optional(Schema.Boolean),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(INLINE_VISUAL_MAX_TITLE_LENGTH)),
  height: Schema.Int.check(
    Schema.isBetween({ minimum: INLINE_VISUAL_MIN_HEIGHT, maximum: INLINE_VISUAL_MAX_HEIGHT }),
  ),
  byteLength: NonNegativeInt.check(Schema.isLessThanOrEqualTo(INLINE_VISUAL_MAX_HTML_BYTES)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type InlineVisualActivityPayload = typeof InlineVisualActivityPayload.Type;

export const OrchestrationGetInlineVisualInput = Schema.Struct({
  threadId: ThreadId,
  visualId: InlineVisualId,
});
export type OrchestrationGetInlineVisualInput = typeof OrchestrationGetInlineVisualInput.Type;

export const OrchestrationGetInlineVisualResult = Schema.Struct({
  visualId: InlineVisualId,
  html: Schema.String,
});
export type OrchestrationGetInlineVisualResult = typeof OrchestrationGetInlineVisualResult.Type;

export const INLINE_VISUAL_EMBED_FENCE = "synara-visual";
