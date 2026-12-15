// Leaf module without xterm so eager surfaces can import it without pulling xterm (~223 KB gzip) into the initial bundle.

import { randomUUID } from "~/lib/utils";

export function randomTerminalId(): string {
  return `terminal-${randomUUID()}`;
}
