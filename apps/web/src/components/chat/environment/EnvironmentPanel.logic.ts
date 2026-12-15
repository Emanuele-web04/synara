export function shouldShowGroupFolderRow(input: {
  isGroupChat: boolean;
  groupFolderPath: string | null;
  nativeShellAvailable: boolean;
}): boolean {
  return input.isGroupChat && Boolean(input.groupFolderPath) && input.nativeShellAvailable;
}
