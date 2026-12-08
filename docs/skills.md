# Skills

Synara Settings → Skills is the cross-provider skill manager. It shows every
`SKILL.md` folder Synara can find, marks which copy wins for the current provider,
and lets you create, edit, import, reveal, and trash skills in Synara-owned folders.

## What it scans

Home-level roots:

- `~/.synara/skills` (Synara's portable library)
- `~/.agents/skills`
- `~/.codex/skills`
- `~/.claude/skills` (including installed Claude plugin skills)
- `~/.cursor/skills` and `~/.cursor/skills-cursor`
- `~/.grok/skills`
- `~/.factory/skills`
- `~/.config/opencode/skills`
- `~/.pi/agent/skills` (or the configured Pi agent directory)
- `~/.omp/agent/skills` (or the configured Oh My Pi agent directory)
- Devin, Cognition, and Windsurf skill folders

Project-level roots are scanned only when you choose **This project**:
`<project>/.synara/skills`, `.codex`, `.claude`, `.cursor`, `.grok`, `.factory`,
`.opencode`, `.pi`, `.omp`, `.agents`, `.devin`, `.cognition`, and `.windsurf`.

A skill is a folder with a `SKILL.md` file. Synara parses YAML frontmatter for
`name`, `description`, display name, and short description. Folders without a
`SKILL.md`, empty folders, and broken symlinks appear under **Needs attention**
instead of disappearing.

## What you can change

Synara writes only these roots:

- `~/.synara/skills/<skill>/`
- `<project>/.synara/skills/<skill>/`

Every provider-native folder is read-only. Synara can reveal it, read it, and copy
it into a Synara root, but it does not edit another tool's files.

- **Add skill** creates a `SKILL.md` in the selected library.
- **Edit** saves `SKILL.md` with an atomic write and a version check. If the file
  changed on disk after you opened it, Synara refuses the save instead of
  overwriting the newer version.
- **Copy to portable library** copies a readable provider or project skill into
  `~/.synara/skills` without changing the source copy.
- **Import** copies a whole folder that contains a `SKILL.md`. Symlinks and special
  files are refused; `.git`, `node_modules`, `.trash`, and dot-directories are
  skipped. The import is capped at 2,000 files, 32 MB, and 16 directory levels.
- **Move to trash** moves the skill folder to `~/.synara/trash/skills/` or
  `<project>/.synara/trash/skills/`, writes a manifest, and leaves other copies
  with the same name alone. Recover files from that trash folder.

## Visibility versus availability

The switch controls whether Synara shows a skill in its composer picker and
injects it into prompts. It does not delete the file and does not force a provider
CLI to forget a copy it loads natively. The detail sheet lists every copy so you
can see the active and shadowed sources.

Global **This computer** visibility applies everywhere. **This project** visibility
adds a project-scoped hide on top of the global list. A globally hidden skill stays
hidden in every project; open **This computer** and turn it back on to restore it.

## Not included yet

Network installs, updates, and a marketplace wait for the trusted extension
contract in [#1043](https://github.com/Emanuele-web04/synara/issues/1043). Portable
migration and export use the bundle direction in
[#1042](https://github.com/Emanuele-web04/synara/issues/1042). There is no
per-provider hard disable, because a provider-native loader can still read a file
on disk.

## Verification

Focused checks for this feature:

```sh
bun run --cwd packages/contracts typecheck
bun run --cwd packages/shared test src/skills.test.ts src/serverSettings.test.ts
bun run --cwd apps/server test src/provider/skillsCatalog.test.ts src/provider/skillsInventory.test.ts src/provider/skillsManager.test.ts src/provider/skillsPaths.test.ts src/provider/Layers/ProviderDiscoveryService.test.ts src/wsRpc.errors.test.ts
bun run --cwd apps/web test src/components/settings/skillsSettingsModel.test.ts src/lib/skillsReactQuery.test.ts src/components/settings/skills/skillEditor.test.ts src/settingsSearchRows.test.ts
bun run --cwd apps/web test:browser src/components/settings/SkillsSettingsPanel.browser.tsx
```
