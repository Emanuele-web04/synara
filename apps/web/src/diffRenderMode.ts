import * as Schema from "effect/Schema";

export const DiffRenderModeSchema = Schema.Literals(["stacked", "split"]);
export type DiffRenderMode = typeof DiffRenderModeSchema.Type;
export const DEFAULT_DIFF_RENDER_MODE: DiffRenderMode = "split";
export const DIFF_RENDER_MODE_STORAGE_KEY = "synara:diff-render-mode:v1";
