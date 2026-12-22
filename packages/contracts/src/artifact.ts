import { Schema } from "effect";
import { ARTIFACT_MAX_HTML_BYTES } from "./artifactLimits";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas";
import { InlineVisualId, INLINE_VISUAL_MAX_TITLE_LENGTH } from "./inlineVisual";

export { ARTIFACT_MAX_HTML_BYTES } from "./artifactLimits";

export const ArtifactId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
export const ArtifactTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(INLINE_VISUAL_MAX_TITLE_LENGTH),
);
export const ArtifactSource = Schema.Struct({
  artifactId: ArtifactId,
  title: ArtifactTitle,
  language: Schema.Literals(["html", "jsx"]),
  source: TrimmedNonEmptyString,
});
export type ArtifactSource = typeof ArtifactSource.Type;

// Only the rendered file crosses the publication boundary. Never send the thread,
// comments, or any of the creator's workspace context with a public snapshot.
export const ArtifactSnapshot = Schema.Struct({
  title: ArtifactTitle,
  html: TrimmedNonEmptyString.check(Schema.isMaxLength(ARTIFACT_MAX_HTML_BYTES)),
  revision: InlineVisualId,
  expectedPublicationUrl: Schema.NullOr(Schema.String),
});
export type ArtifactSnapshot = typeof ArtifactSnapshot.Type;

export const ArtifactPublication = Schema.Struct({
  url: Schema.String,
  revision: InlineVisualId,
});
export type ArtifactPublication = typeof ArtifactPublication.Type;
export const ArtifactShareResult = Schema.Struct({
  publication: Schema.NullOr(ArtifactPublication),
});
export type ArtifactShareResult = typeof ArtifactShareResult.Type;
export type ArtifactShareRequest =
  | { action: "publish"; artifactId: string; snapshot: ArtifactSnapshot }
  | { action: "status" | "revoke"; artifactId: string };

export const ArtifactRequest = Schema.Struct({
  threadId: ThreadId,
  artifactId: ArtifactId,
  revision: InlineVisualId,
  scope: Schema.optional(Schema.String),
  expectedPublicationUrl: Schema.optional(Schema.NullOr(Schema.String)),
  action: Schema.Literals(["preview", "status", "publish", "revoke", "convert", "export"]),
});
export type ArtifactRequest = typeof ArtifactRequest.Type;
export const ArtifactResult = Schema.Struct({
  title: Schema.optional(ArtifactTitle),
  revision: Schema.optional(InlineVisualId),
  html: Schema.optional(Schema.String),
  publication: Schema.optional(Schema.NullOr(ArtifactPublication)),
});
export type ArtifactResult = typeof ArtifactResult.Type;
