# Remote desktop announcements

Desktop builds with this feature can show an operator-authored notice independently of the desktop updater. Versions shipped before the feature cannot receive these notices. An offline client sees a notice only after it reconnects and refreshes the feed.

## Publishing

Edit [`announcements/desktop.json`](../announcements/desktop.json) in a reviewed pull request to `main`. The app requests the public file from GitHub's raw-content CDN on startup, after reconnect or window focus when stale, and at most every 30 minutes while active. GitHub may cache it; delivery is best effort, not a notification or a guaranteed deadline. Remove old items after they expire. Keep the whole JSON file under 16 KiB and at most 20 entries.

Each entry needs a unique lowercase `id`, plain-text `title` (up to 100 characters), `message` (up to 300), an `https://trysynara.com/` or `https://www.trysynara.com/` link, an ISO `expiresAt`, and a nonempty `channels` array containing `production`, `beta`, or `remote`. Optional `minVersion` and `maxVersion` are inclusive numeric `major.minor.patch` bounds. Prerelease suffixes select a channel but are not part of the numeric comparison. Issue a new ID when a materially new notice should be displayed again. Expired, dismissed, malformed and nonmatching notices do not display. The app persists at most 100 dismissed IDs in its own local storage; Stable and Beta keep their usual separate app data.

Example (not an active announcement):

```json
{
  "schemaVersion": 1,
  "announcements": [
    {
      "id": "example-update-notice",
      "title": "Update available",
      "message": "Review the update instructions for your version.",
      "url": "https://trysynara.com/docs/troubleshooting/desktop-and-updates",
      "expiresAt": "2030-01-01T00:00:00Z",
      "channels": ["production"],
      "minVersion": "1.8.1",
      "maxVersion": "1.8.1"
    }
  ]
}
```

Content is rendered as text, never HTML or executable instructions, and links are restricted to the official website. A notice cannot start an update or approve a tool. Clients do not send account IDs, prompts, chat content, project names, credentials or other application data in the request; GitHub receives the normal network address and user-agent for the public file request. The browser sends no credentials or referrer. Review the content and link before merging: whoever can change the feed controls a message shown in the app.
