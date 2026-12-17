/** Pass as `shell`: Windows resolves `.cmd` shims such as `bun.cmd` only through a shell. */
export const WINDOWS_CMD_SHIM_SHELL = process.platform === "win32";
