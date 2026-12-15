import { execProcessFile } from "@synara/shared/processRuntime";

const HYPRCTL_TIMEOUT_MS = 2_000;
const HYPRCTL_MAX_BUFFER_BYTES = 1024 * 1024;
const MINIMIZED_WORKSPACE = "special:minimized";
const FULLSCREEN_MODE_MAXIMIZED = 1;

export type HyprctlExec = (args: ReadonlyArray<string>) => Promise<string>;

export interface HyprlandWindowControls {
  /** Resolves `false` when Hyprland did not take the request, so callers can fall back. */
  readonly minimize: () => Promise<boolean>;
  readonly toggleMaximize: () => Promise<boolean>;
  /** `null` when Hyprland has no window for this app or cannot be asked. */
  readonly readIsMaximized: () => Promise<boolean | null>;
}

interface HyprlandWindow {
  readonly address: string;
  readonly workspace: string;
  readonly fullscreen: number;
}

function parseHyprlandWindow(value: unknown, pid: number): HyprlandWindow | null {
  if (value == null || typeof value !== "object") return null;
  const record = value as {
    readonly address?: unknown;
    readonly pid?: unknown;
    readonly fullscreen?: unknown;
    readonly workspace?: { readonly name?: unknown };
  };
  if (record.pid !== pid || typeof record.address !== "string") return null;
  return {
    address: record.address,
    workspace: typeof record.workspace?.name === "string" ? record.workspace.name : "",
    fullscreen: typeof record.fullscreen === "number" ? record.fullscreen : 0,
  };
}

function execHyprctl(env: NodeJS.ProcessEnv): HyprctlExec {
  return (args) =>
    new Promise((resolve, reject) => {
      execProcessFile(
        "hyprctl",
        args,
        {
          encoding: "utf8",
          env,
          timeout: HYPRCTL_TIMEOUT_MS,
          maxBuffer: HYPRCTL_MAX_BUFFER_BYTES,
        },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
}

function swallowFailure<T>(fallback: T, run: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await run();
    } catch {
      return fallback;
    }
  };
}

function makeHyprlandWindowControls(pid: number, exec: HyprctlExec): HyprlandWindowControls {
  const readJson = async (query: string): Promise<unknown> => JSON.parse(await exec(["-j", query]));

  const focusedOwnWindow = async (): Promise<HyprlandWindow | null> =>
    parseHyprlandWindow(await readJson("activewindow"), pid);

  const dispatch = async (lua: string, classic: ReadonlyArray<string>): Promise<boolean> => {
    if ((await exec(["dispatch", lua])).trim() === "ok") return true;
    return (await exec(["dispatch", ...classic])).trim() === "ok";
  };

  return {
    minimize: swallowFailure(false, async () => {
      const window = await focusedOwnWindow();
      if (!window) return false;
      const moved = await dispatch(
        `hl.dsp.window.move({ workspace = "${MINIMIZED_WORKSPACE}", follow = false, window = "address:${window.address}" })`,
        [`movetoworkspacesilent ${MINIMIZED_WORKSPACE},address:${window.address}`],
      );
      if (!moved) return false;
      await dispatch(`hl.dsp.focus({ workspace = "${window.workspace}" })`, [
        `workspace ${window.workspace}`,
      ]);
      return true;
    }),
    toggleMaximize: swallowFailure(false, async () => {
      const window = await focusedOwnWindow();
      if (!window) return false;
      return dispatch(
        `hl.dsp.window.fullscreen({ mode = "maximized", action = "toggle", window = "address:${window.address}" })`,
        [`fullscreen ${FULLSCREEN_MODE_MAXIMIZED}`],
      );
    }),
    readIsMaximized: swallowFailure(null, async () => {
      const clients = await readJson("clients");
      if (!Array.isArray(clients)) return null;
      for (const client of clients) {
        const window = parseHyprlandWindow(client, pid);
        if (window) return window.fullscreen === FULLSCREEN_MODE_MAXIMIZED;
      }
      return null;
    }),
  };
}

export function resolveHyprlandWindowControls(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly pid: number;
  readonly exec?: HyprctlExec;
}): HyprlandWindowControls | null {
  if (input.platform !== "linux" || !input.env.HYPRLAND_INSTANCE_SIGNATURE?.trim()) return null;
  return makeHyprlandWindowControls(input.pid, input.exec ?? execHyprctl(input.env));
}
