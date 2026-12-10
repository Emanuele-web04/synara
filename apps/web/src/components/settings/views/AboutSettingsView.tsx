// FILE: AboutSettingsView.tsx
// Purpose: Settings › About: version and release history.
// Layer: Settings view
// Exports: AboutSettingsView

import { AboutSettingsSection } from "~/components/settings/AdvancedSettingsPanel";

export function AboutSettingsView({ onOpenReleaseHistory }: { onOpenReleaseHistory: () => void }) {
  return (
    <div className="space-y-6">
      <AboutSettingsSection onOpenReleaseHistory={onOpenReleaseHistory} />
    </div>
  );
}
