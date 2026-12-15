// FILE: syntaxHighlightingLimits.ts
// Purpose: Shared input bound for chat and file-preview code highlighting.
// Layer: Web syntax highlighting policy

export const MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS = 250_000;
// Mermaid parses diagrams synchronously before layout; oversized fences keep their source.
export const MAX_MERMAID_DIAGRAM_LENGTH = 50_000;
