# Subagent row overlap — evidence

Same fixture rendered by the real `SubagentRunCard` with the app stylesheet
(Chromium, 820×220 viewport, 760 px card). The card is expanded and the row shows
the launch header plus one live subagent: name `Review PR 24`, role `general`,
model `spider/deepseek/deepseek-v4.1-flash`, the status word `Running`, the live
command `cat …/server/src/connectors.rs`, and the duration.

| File         | What it shows                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `before.png` | Role and model are `shrink-0`. The 280 px model id overflows the identity column and paints through `Running` and the command. |
| `after.png`  | Role and model shrink and truncate first. The line is readable; the name keeps its width and no text overlaps.                 |

The fixture harness used to capture these images was temporary and is not part of
the change.
