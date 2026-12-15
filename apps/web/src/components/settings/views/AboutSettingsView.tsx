import { AboutSettingsSection } from "~/components/settings/AdvancedSettingsPanel";

export function AboutSettingsView({ onOpenReleaseHistory }: { onOpenReleaseHistory: () => void }) {
  return (
    <div className="space-y-6">
      <AboutSettingsSection onOpenReleaseHistory={onOpenReleaseHistory} />
    </div>
  );
}
