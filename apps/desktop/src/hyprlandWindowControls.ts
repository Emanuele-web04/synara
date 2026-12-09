export type HyprctlExec = (args: ReadonlyArray<string>) => Promise<string>;

export interface HyprlandWindowControls {
  readonly minimize: () => Promise<boolean>;
  readonly toggleMaximize: () => Promise<boolean>;
  readonly readIsMaximized: () => Promise<boolean | null>;
}

export function resolveHyprlandWindowControls(_input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly pid: number;
  readonly exec?: HyprctlExec;
}): HyprlandWindowControls | null {
  throw new Error("not implemented");
}
