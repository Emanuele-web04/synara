# Large imported workspaces in the project sidebar

A [macOS profile of Synara 2.4.1](https://gist.github.com/mantrakp04/e3bff625810bcedefbe918a3689e565e)
reported a long startup stall and lag during archive bursts. An import can leave hundreds of
expanded projects, including paths that no longer exist. The renderer created the controls,
hover cards, sortable registrations and favicon probes for every project at once. Each image
result notified every mounted logo and chevron. Every shell event also notified the entire
store, even when the server delivered a single replay.

## Matched Chromium run

The same Vitest browser fixture ran on the [v2.4.1 source](https://github.com/Emanuele-web04/synara/commit/3c44fd90f6501202ac6a1a2e3d6fc939bafc80ad)
before and after applying just the renderer changes. Times are wall-clock samples from one
pair of local runs. The test imported the sidebar and chat view before starting the timer to
keep their Vite compilation out of the comparison. The measurements include React and the
mocked transport. They exclude Electron startup, provider sessions and real Git access.

| Measurement                                                      |      v2.4.1 |   Patched |
| ---------------------------------------------------------------- | ----------: | --------: |
| App mount to two frames after hydration and first project header |    5,034 ms |  1,020 ms |
| Mounted project headers / thread rows                            | 936 / 1,248 |   15 / 15 |
| Descendant elements in the project list                          |      51,182 |     1,677 |
| Favicon probe image sources assigned                             |         936 |        16 |
| Active Git status queries for fixture worktrees                  |         134 |         3 |
| 70-event replay to settled sample                                |    2,733 ms |    162 ms |
| 70 live events sent together to settled sample                   |    1,676 ms |     69 ms |
| Sidebar summary notifications per burst                          |          70 |         1 |
| Initial project list height                                      |   75,018 px | 75,018 px |
| Jump to the last project, including two frames                   |      168 ms |     41 ms |

After both bursts the list measured 73,058 px in both builds before and after the jump. A jump
beyond the overscan area has to mount the new rows. Other runs saw a 26 ms jump on v2.4.1 and
up to 46 ms with the patch. A single jump sample is too variable to establish a scrolling speedup.
A burst spread over multiple browser tasks can still produce multiple updates. These measurements
cannot predict the original user's packaged startup time, memory use or performance on other hardware.

The fixture used a 1280 × 820 viewport, manual sort and 936 expanded projects. It generated
1,808 threads across 666 single-thread projects, 144 with two, 93 with three, two with 192,
one with 191 and 30 empty projects. Eight threads were archived. Every sixth project starting
at index 1 through index 799 had a dedicated worktree on its first thread. Each burst updated
35 different background threads twice, setting the archive time and changing the title. The
timer stopped two animation frames after the last title reached the store. Favicon responses
were mocked with HTTP 204.

## Rendering and ordering guarantees

- Above 48 projects, the list keeps one lightweight slot per project. One intersection observer
  mounts local rows within 400 px of the viewport. The first 16 projects cover the initial paint.
  Remote rows keep their session-owned controls. Focused and dragged rows remain mounted.
- Slots reserve the same space as the existing header, disclosure, children and paging row.
  Grouping by project keeps each drag target and its expandable children together. A single
  manually paged project can still have many children.
- Only mounted project rows subscribe to pull request and worktree status queries. The full
  ordered model still drives shortcuts, selection and drop destinations. Import identities,
  stored expansion choices, history and project paths are unchanged.
- Replay and reconnect buffers apply in sequence before publishing their result. Existing
  background updates can now share a 16 ms timer across browser tasks, even when
  animation frames stall. The measurements above predate this follow-up. Subscribed
  sessions, new threads, drafts and attention changes retain synchronous handling.
  Snapshots, subscription changes, removals and teardown flush pending updates.

## Regression checks

Run from the repository root with the browser test dependencies installed.

```sh
bun run --cwd apps/web test storeProjection.test.ts Sidebar.logic.test.ts useThreadPullRequests.test.ts
bun run --cwd apps/web test:browser EventRouter.browser ProjectSidebarIcon.browser
```

The browser tests check mounted counts, active queries, focus, scrolling, drag order and
notification boundaries using a separate deterministic fixture. They avoid machine-specific
timing thresholds.
