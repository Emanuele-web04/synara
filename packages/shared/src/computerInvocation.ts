import type { ComputerControlMode } from "@synara/contracts";

export const COMPUTER_USE_SLASH_COMMAND = "computer-use";

export function parseComputerInvocation(text: string | undefined): { prompt: string } | null {
  if (!text) return null;
  // Four spaces or a tab are Markdown code indentation, not a command. Quotes,
  // fenced code, attachment blocks and mentions elsewhere never match.
  const match = /^ {0,3}\/computer-use(?:[ \t\r\n]+([\s\S]*))?$/i.exec(text);
  return match ? { prompt: (match[1] ?? "").trim() } : null;
}

export function resolveComputerInvocationMode(input: {
  readonly messageText?: string | undefined;
  readonly dispatchOrigin?: string | undefined;
  readonly enableComputerControl?: boolean | undefined;
  readonly computerControlMode?: ComputerControlMode | undefined;
}): ComputerControlMode {
  if (input.computerControlMode !== undefined) return input.computerControlMode;
  if (input.enableComputerControl === true) return "chat";
  const userAuthored = input.dispatchOrigin === undefined || input.dispatchOrigin === "user";
  return userAuthored && parseComputerInvocation(input.messageText) ? "request" : "off";
}
