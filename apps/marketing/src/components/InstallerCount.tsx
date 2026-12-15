const installerCountFormat = new Intl.NumberFormat("en-US");

function formatInstallerCount(count: number): string {
  return installerCountFormat.format(count);
}

type InstallerCountProps = {
  initialCount: number | null;
};

export default function InstallerCount({ initialCount }: InstallerCountProps) {
  if (initialCount === null || initialCount <= 0) {
    return <span>Already downloaded by developers across macOS, Windows, and Linux.</span>;
  }

  return (
    <span>
      Already downloaded by{" "}
      <span className="font-medium text-[var(--text-primary)]">
        {formatInstallerCount(initialCount)} people
      </span>
    </span>
  );
}
