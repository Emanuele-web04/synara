# Pending question card hide — evidence

Captured in Chromium from the production `UserInputQuestionForm` and `ComposerCapsule`
components with the app stylesheet. The assistant message and composer are a static
frame; no provider or live session is involved.

- `before.png`: a long pending question fills the space above the composer. The card has
  no control that reveals the transcript without answering or cancelling the question.
- `after.png`: a chevron-down hide control appears in the card header.
- `after-hidden.png`: the card collapses to a capsule above the composer with the question
  text. Clicking the capsule reopens the card.

Automated browser coverage in `ChatView.browser.tsx` asserts hide → capsule → reopen,
keeps a selected option and a typed custom answer, and confirms that hiding sends no
`thread.user-input.respond` command.
