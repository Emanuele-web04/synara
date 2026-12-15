import { createContext, type ReactNode } from "react";

/**
 * Draws the visual with this id, or null when this transcript has no such
 * visual. Absent outside the transcript and inside a visual, where an embed
 * fence renders as plain code.
 */
export const InlineVisualEmbedContext = createContext<((visualId: string) => ReactNode) | null>(
  null,
);
