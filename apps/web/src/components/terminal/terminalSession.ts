import { type NativeApi } from "@synara/contracts";

// Dynamic import keeps the xterm runtime (~223 KB gzip) out of the eager router graph; closes are rare and the chunk is usually resident.
async function disposeTerminalRuntime(threadId: string, terminalId: string): Promise<void> {
  try {
    const { terminalRuntimeRegistry } = await import("./terminalRuntimeRegistry");
    terminalRuntimeRegistry.disposeTerminal(threadId, terminalId);
  } catch (error) {
    console.error("Failed to dispose terminal runtime", { threadId, terminalId, error });
  }
}

// Guarded closes must never fall back to `exit`: rejection preserves the session.
export async function disposeAndCloseTerminalSession(input: {
  api: NativeApi | undefined;
  threadId: string;
  terminalId: string;
  clearHistoryBeforeClose?: boolean;
  deleteHistory?: boolean;
  processAlreadyExited?: boolean;
  requireStructuredClose?: boolean;
  onlyIfIdle?: boolean;
}): Promise<void> {
  const { api, threadId, terminalId } = input;
  const preserveUntilClosed = input.requireStructuredClose || input.onlyIfIdle;
  // Dispose the old runtime now so a late reply from a fire-and-forget close cannot dispose a reopened id's replacement.
  if (!preserveUntilClosed) await disposeTerminalRuntime(threadId, terminalId);
  try {
    if (api && "close" in api.terminal && typeof api.terminal.close === "function") {
      if (input.clearHistoryBeforeClose && !input.onlyIfIdle) {
        await api.terminal.clear({ threadId, terminalId }).catch(() => undefined);
      }
      await api.terminal.close({
        threadId,
        terminalId,
        deleteHistory: input.deleteHistory ?? true,
        ...(input.onlyIfIdle ? { onlyIfIdle: true } : {}),
      });
    } else {
      throw new Error("Unable to close the terminal: server connection is unavailable.");
    }
  } catch (error) {
    if (preserveUntilClosed) throw error;
    if (!input.processAlreadyExited) {
      await api?.terminal.write({ threadId, terminalId, data: "exit\n" }).catch(() => undefined);
    }
  }
  if (preserveUntilClosed) await disposeTerminalRuntime(threadId, terminalId);
}
