// FILE: _chat.code.tsx
// Purpose: Registers the code-mode REPL under the shared chat shell.
// Layer: Route
// Exports: Route

import { createFileRoute } from "@tanstack/react-router";

import { CodeModeRepl } from "~/components/codeMode/CodeModeRepl";

export const Route = createFileRoute("/_chat/code")({
  component: CodeModeRepl,
});
