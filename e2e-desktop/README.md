# Synara end-to-end UI tests

End-to-end UI tests for the Synara workspace, driven with the [e2e](https://e2e.dev)
framework. The suite exercises the real React application the desktop shell renders:
boot and onboarding, primary navigation, chat creation and composer behavior,
agent/provider surfaces, and edge cases.

## Layout

- `e2e.config.ts` — web engine target pointing at the dev server
- `tests/helpers.ts` — onboarding dismissal chain and workspace bootstrap
- `tests/boot.e2e.ts` — shell boot, landing, overlay dismissal
- `tests/navigation.e2e.ts` — every primary-rail surface loads
- `tests/chat.e2e.ts` — composer states, send enablement, thread creation
- `tests/bots.e2e.ts` — provider/agent settings surfaces
- `tests/edge-cases.e2e.ts` — empty states, search, banner dismissal, sidebar toggling
- `capture-screenshots.mjs` — full-page captures of every tested state

## Running

```sh
# from the repository root, start the dev stack (server + web):
bun run dev

# then, here:
npm install
npx e2e run
```

Every failure leaves a trace in `.e2e/results/<test>/` with the full
accessibility tree and a screenshot at the failure point.

## Screenshots

```sh
node capture-screenshots.mjs   # writes screenshots/*.png
```

## Notes and limitations

- Tests share the dev server home, so server-persisted state (intro dismissed,
  created threads) carries across runs; selectors are written to tolerate both
  fresh and used homes.
- The provider-update notice only appears on machines with outdated provider
  CLIs; tests treat it as optional.
- Direct testing of the packaged Electron shell through `@e2e-dev/electron` is
  currently blocked: the shell gates window creation on the backend handshake
  and the engine's DevTools pipe never enumerates the window (the window opens
  physically — verified through the macOS window server — but does not surface
  as a CDP target). The web engine covers the same React UI the shell renders.
