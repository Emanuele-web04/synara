import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { formatDayAwareTimestamp } from "../timestampFormat";
import { SettingsSection } from "../components/settings/SettingsPanelPrimitives";

describe("locale-aware presentation", () => {
  it("names weekdays", () => {
    const now = new Date(2026, 2, 17, 12, 0);
    const monday = new Date(2026, 2, 16, 9, 5).toISOString();
    expect(formatDayAwareTimestamp(monday, "24-hour", now)).toMatch(/^Monday /);
  });
});

it("keeps project names that match translation keys unchanged in settings groups", () => {
  expect(
    renderToStaticMarkup(
      <SettingsSection title="workspace:toast_settings" translateTitle={false}>
        <span>data</span>
      </SettingsSection>,
    ),
  ).toContain(">workspace:toast_settings</h2>");
  expect(
    renderToStaticMarkup(
      <SettingsSection title="workspace:toast_settings">
        <span>data</span>
      </SettingsSection>,
    ),
  ).toContain(">Settings</h2>");
});
