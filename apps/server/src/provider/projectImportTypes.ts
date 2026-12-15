// Provider-owned discovery metadata. Runtime bindings and import decisions belong to orchestration.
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
  /** Server-discovered location relative to the selected store. Never accepted from an RPC. */
  readonly transcriptFile?: string;
  readonly unassigned?: boolean;
  readonly exportDir?: string;
  readonly rolloutPath?: string;
  readonly exportModel?: string;
}

export interface NativeProjectImportCatalog {
  readonly sourceHome: string;
  readonly projects: ReadonlyArray<NativeImportProject>;
  readonly sessions: ReadonlyArray<NativeImportSession>;
  /** Only the newest sessions up to the requested limit were read. */
  readonly truncated?: boolean;
  /** First unreadable file during a scan. Other sessions remain selectable. */
  readonly skippedFile?: string;
}
