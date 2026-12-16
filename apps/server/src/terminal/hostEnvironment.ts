const TERMINAL_ENV_BLOCKLIST = new Set([
  "PORT",
  "ELECTRON_RENDERER_PORT",
  "ELECTRON_RUN_AS_NODE",
  // An inherited host TERM (e.g. xterm-ghostty) and TERMINFO make spawned shells hit missing terminfo and garble line editing.
  "TERM",
  "TERMINFO",
  "TERMINFO_DIRS",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "TERM_SESSION_ID",
  // Host color overrides must not leak in: a harness shell (e.g. codex exec sets NO_COLOR=1) would blank every ANSI color.
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLORFGBG",
  "COLORTERM",
  "GHOSTTY_RESOURCES_DIR",
  "GHOSTTY_BIN_DIR",
  "ITERM_PROFILE",
  "ITERM_SESSION_ID",
  "KITTY_WINDOW_ID",
  "KITTY_PID",
  "KITTY_INSTALLATION_DIR",
  "WEZTERM_EXECUTABLE",
  "WEZTERM_CONFIG_FILE",
  "WEZTERM_PANE",
  "WEZTERM_UNIX_SOCKET",
  "ALACRITTY_SOCKET",
  "ALACRITTY_WINDOW_ID",
]);

function shouldExcludeTerminalEnvKey(key: string): boolean {
  const normalizedKey = key.toUpperCase();
  if (normalizedKey.startsWith("SYNARA_")) {
    return true;
  }
  if (normalizedKey.startsWith("VITE_")) {
    return true;
  }
  return TERMINAL_ENV_BLOCKLIST.has(normalizedKey);
}

/** The user's environment without what belongs to this server process or the terminal it runs in. */
export function withoutHostEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) => value !== undefined && !shouldExcludeTerminalEnvKey(key),
    ),
  );
}
