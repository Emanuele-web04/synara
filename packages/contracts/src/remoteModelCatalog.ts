import { Schema } from "effect";

import { boundedTrimmedNonEmptyString } from "./baseSchemas";

/** Published on `main`, so a new Claude release reaches installed apps without an app release. */
export const REMOTE_MODEL_CATALOG_URL =
  "https://raw.githubusercontent.com/Emanuele-web04/synara/main/catalog/models.json";

export const RemoteModelCatalogClaudeModel = Schema.Struct({
  slug: Schema.String.check(Schema.isPattern(/^claude-[a-z]+-\d{1,2}(?:-\d{1,2})?$/)),
  name: boundedTrimmedNonEmptyString(64),
});
export type RemoteModelCatalogClaudeModel = typeof RemoteModelCatalogClaudeModel.Type;

// The remote catalog can only add selectable models; aliases, defaults and capabilities stay in the app.
export const RemoteModelCatalogDocument = Schema.Struct({
  version: Schema.Literal(1),
  claudeAgent: Schema.Array(RemoteModelCatalogClaudeModel).check(Schema.isMaxLength(50)),
});
export type RemoteModelCatalogDocument = typeof RemoteModelCatalogDocument.Type;
