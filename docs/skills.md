# Skills

Synara Settings → Skills is the cross-provider skill manager. It shows every
`SKILL.md` folder Synara can find, marks which copy wins for the current provider,
and lets you create, edit, import, reveal, and trash skills in Synara-owned folders.

## Find a skill and inspect its copies

Choose **This computer** or **This project**, then search by name, description,
provider, or path. Search results are ranked across sources. Use the filter to see
skills shown in the picker, hidden skills, skills with an editable copy, or names
with multiple copies. **All sources** shows the number of distinct skill names
in each source. Filtering by a source includes its shadowed copies, too.
**Clear filters** resets search and filtering.

Use the priority menu to preview which copy Synara would select for another
provider. This changes the preview only. It leaves your chat provider and visibility
settings alone. **Default priority** uses the last chat's provider instance and
its configured skill folders for this computer and that chat's project. Other projects
use their own defaults. Native provider matches take priority. In a worktree,
Synara also looks for portable skills in the original project's `.synara/skills`.

Open a skill by name or copy count, then select a path under **On-disk copies**.
The preview, reveal, edit, and trash actions follow that selection. Selecting a
copy does not activate it. If the active file is read-only, select a writable
Synara copy to edit it. Check the path before saving, especially when a project
inherits a computer-wide skill.

Choose **Compare files** to see the differences between two `SKILL.md` files.
The selected copy stays on the right. Choose a different comparison file on the
left if there are more than two copies. The actions at the bottom always apply
to the selected copy. A link that resolves outside its skills folder stays listed
with an explanation and is excluded from comparisons.

## Write and recover drafts

Choose **This computer** or select a project, then choose **Create with agent**.
Describe your workflow in the new chat and send the draft when ready. For example,
ask for release notes grouped by audience with a link for each change. Agents with
`synara_propose_skill` can put a draft in the chat. Choose **Review skill**,
check the destination, edit the instructions and choose **Save**. Each proposal
keeps its own draft. If the agent can only return text, use **Add skill**.

To return to an unsent creator chat after restarting Synara, open **Skills** on
the same computer, select the original scope and choose **Resume draft**.

**Add skill** starts a blank file. Choose **Start from template** before typing
to start with a code review, debugging, or handoff checklist. **Write** edits the
skill and **Preview** renders its Markdown body without fetching images or
opening links. The copy button copies the full source including frontmatter.

**Keep draft** and Escape keep unsaved text in this tab's session storage.
Reopen the same file or choose **Add skill** in the same scope to resume after
a reload. There is one new-skill draft per scope and one edit draft per file.
If the file changed on disk, the editor shows the new version above your draft.
Copy changes you want to keep into your draft, choose **Continue with my draft**,
then **Save**. Choose **Discard draft** and confirm to use the disk version.
Save your work to disk before closing the tab.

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

- **Add skill** creates a `SKILL.md` in the selected library. A skill cannot
  contain another install. Synara preserves folders that group multiple skills
  and rejects names that differ from an existing folder only by capitalization.
  Your home folder cannot double as a project skills library.
- **Edit** saves `SKILL.md` with an atomic write and a version check. If the file
  changed on disk after you opened it, Synara refuses the save instead of
  overwriting the newer version.
- **Copy to portable library** copies a readable provider or project skill into
  `~/.synara/skills` without changing the source copy. For a standalone Pi or Oh My Pi
  Markdown file, Synara installs just that file as `SKILL.md`.
- **Import** copies a whole folder that contains a `SKILL.md`. The suggested
  destination follows the source until you customize it. Changing either path
  clears the replacement checkbox. If the destination skill changes during
  the copy, the replacement stops. Symlinks and special
  files are refused; `.git`, `node_modules`, `.trash`, and dot-directories are
  skipped. On POSIX systems executable helpers retain owner execute permission.
  The import is capped at 2,000 files, 32 MB, and 16 directory levels.
- **Move to trash** moves the skill folder to `~/.synara/trash/skills/` or
  `<project>/.synara/trash/skills/`, writes a manifest, and leaves other copies
  with the same name alone.
- Open **Trash** in the original scope and choose **Restore** to return a folder
  and its supporting files. If the original path is occupied, move the conflicting
  folder first. Changed files, broken records, links, special files, and trees over
  2,000 entries or 16 levels require manual recovery from the trash directory.

## Visibility versus availability

Use **Select** to change several skills together. Select rows or choose
**Select all results**, then **Show in picker** or **Hide from picker**. This
saves one visibility update. Changing search or filters clears the selection.
Project selection skips globally hidden skills. File operations remain individual.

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
