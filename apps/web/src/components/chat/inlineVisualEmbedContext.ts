import { createContext, type ReactNode } from "react";

export const InlineVisualEmbedContext = createContext<((visualId: string) => ReactNode) | null>(
  null,
);
