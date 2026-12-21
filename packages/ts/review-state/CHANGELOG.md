# @osdlc/review-state

## 0.1.1

### Patch Changes

- Updated dependencies [176da96]
- Updated dependencies [60fdac3]
- Updated dependencies [725a2fe]
  - @osdlc/typed-gh@0.22.0

## 0.1.0

- First version. The review state of a pull request, kept as one JSON file on
  `refs/pr-review/<pr>` at a git remote with compare-and-swap writes, and the
  `review-state` command: `read`, `claim`, `record`, `answer`, `release`,
  `archive`, `rebuild` and `from-pr` for the state; `post`, `reply`,
  `comment` and `resolve-thread` for GitHub; `validate-findings` and
  `validate-answers` for an agent's reply. `main` runs the command line, and
  `parseReviewState`, `parseJsonArrays`, `diffFiles`, `validateFindings`,
  `validateAnswers` and `parseItemIds` are its pure parts. The state ref is a
  lease of `@osdlc/ref-lease`. It was the review state of sdlc's `pr-review`
  and `pr-respond` skills.
