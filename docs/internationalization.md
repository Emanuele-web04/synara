# Interface text

Synara's interface is written in English and translated into the languages listed in `packages/contracts/src/uiLocale.ts`. **Settings → General → Interface language** picks one; System, the default, follows the device's language order and falls back to English. Dates, times and numbers keep the reader's regional format unless it belongs to another language than the interface.

## The rule

1. Write the English text in `packages/shared/src/locales/en/<namespace>.json` and read it through `t()`.
2. Leave the other languages alone. `bun run i18n:translate` fills them in after the change is on `main`.

A message with no translation yet, or whose English has changed since, never blocks CI or a release. A missing one shows English. Because feature changes touch only English files, parallel branches do not conflict on translations.

## Ownership

- `packages/contracts/src/uiLocale.ts` lists the languages, their names, and the system languages that map to them.
- `packages/shared/src/locales/en/<namespace>.json` holds the source text.
- `packages/shared/src/locales/<language>/web.json` and `desktop.json` hold the generated translations. `translated-source.json` records a hash of the English each one was made from. Do not edit these files by hand in a feature change.
- `apps/web/src/i18n` owns the React translator and the language switch. English is bundled; every other language is one file, downloaded only when it is selected. A language change remounts the app, so components may import `t` directly or use `useTranslation()`.
- `apps/desktop/src/i18n.ts` translates native menus and startup dialogs. The renderer mirrors the chosen language to `desktop-language.json` in the user-data folder, so it is known before a window opens.

These stay English: text the server writes (errors, activity labels, provider status), agent prompts, logs, the code editor's own menus, the sign-in and pairing screens shown before the app loads, and the macOS permission prompts.

## Adding or changing copy

Use stable semantic keys, such as `settings:searchSettings`, rather than English sentences as IDs. Keep keys unchanged when wording changes; the translation script notices the new wording.

```tsx
const { t } = useTranslation();
return <button>{t("common:form_cancel")}</button>;
```

Reuse an existing key only when it represents the same meaning. Use full messages with named interpolation values and plural forms (`_one`, `_other`) for counts; the script adds the forms other languages need. Avoid composing sentences from separate prefixes, nouns, and suffixes. Do not call `t()` at module scope: the language is not known there.

For styled text or links inside a sentence, use `Translation` with named React slots. Catalogs supply wording and slot placement, while source code owns components, URLs, handlers, and properties. Do not put HTML attributes or executable markup in catalogs. Never insert catalog strings with `innerHTML`.

Keep user-authored content, provider output, model IDs, commands, filenames, URLs, protocol values, raw error details, and agent-facing prompts out of the catalogs. Do not persist catalog text or classify events by it; keep stable identifiers and render the label at the presentation boundary.

Every searchable Settings row uses an explicit stable `target` and matching DOM `id`. Never derive anchors, persisted values, or action identifiers from displayed text.

## Translating

```sh
bun run i18n:translate --check   # count what is missing; changes nothing
bun run i18n:translate           # translate it
```

The script needs a signed-in `claude` CLI and runs it without tools, settings or MCP servers. It translates only new and changed messages, saves after every batch, and can be interrupted and run again. A reply that loses a placeholder, tag, or product name is retried and then left in English. `--review` rereads the existing translations instead and rewrites only the ones that are wrong. `--locale it` limits a run to one language and `--model <name>` picks the model.

To add a language, add it to `uiLocale.ts` and `nativeLocalizationResources.ts`, then run the script. Right-to-left languages also need the layout checked in both directions first.

## Verification

```sh
bun run i18n:check
```

It is deterministic and read-only. It verifies that every referenced key exists in English, that interpolation and message markup are valid, and that no UI text bypasses the catalogs; its narrow exemptions document product names and technical examples. CI runs it in the static lane.
