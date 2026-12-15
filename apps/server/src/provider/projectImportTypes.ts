export interface NativeImportProject {
  readonly id: string;
  readonly title: string;
  readonly roots: ReadonlyArray<string>;
}

export interface NativeImportSession {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
  readonly projectId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archived: boolean;
  readonly rolloutPath?: string;
}

export interface NativeProjectImportCatalog {
  readonly sourceHome: string;
  readonly projects: ReadonlyArray<NativeImportProject>;
  readonly sessions: ReadonlyArray<NativeImportSession>;
  readonly truncated?: boolean;
}
