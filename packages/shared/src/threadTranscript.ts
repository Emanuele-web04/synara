import type { MessageId } from "@synara/contracts";
import { extractTrailingBrowserAnnotations } from "./browserAnnotationPrompt.ts";

const EMBEDDED_ASSISTANT_SELECTIONS_PATTERN =
  /\n*<assistant_selection>\n[\s\S]*?\n<\/assistant_selection>(?=\n*(<terminal_context>\n[\s\S]*?\n<\/terminal_context>\s*)?(<file_comments>\n[\s\S]*?\n<\/file_comments>\s*)?(<pasted_text>\n[\s\S]*?\n<\/pasted_text>\s*)?(<pull_request_context>\n[\s\S]*?\n<\/pull_request_context>\s*)?$)/;

export function stripEmbeddedAssistantSelections(prompt: string): string {
  return prompt.replace(EMBEDDED_ASSISTANT_SELECTIONS_PATTERN, "");
}

// Live page targets are scoped to the source thread. Quoted replies travel as attachments.
export function importedUserMessageText(text: string, id: MessageId): string {
  return stripEmbeddedAssistantSelections(extractTrailingBrowserAnnotations(text, id).promptText);
}
