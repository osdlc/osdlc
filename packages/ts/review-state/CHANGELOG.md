# @osdlc/review-state

## [Unreleased]

## [0.2.0] - 2026-12-22

### Added

- b09690b: `postReview`, `checkReviewPayload`, `reply`, `comment`, `resolveThread`, `PostError`, `Posted` and `ReviewPayload` are exported, all experimental, so a caller can post without going through the command line.

### Changed

- 46ebbe6: **Breaking:** `parseJsonArrays` now throws on empty text, a top-level value that is not a list (such as gh's error body for a failed read) and an item that is not an object; it used to return what it could. It also reads the spliced pages that gh 2.45 and later print when the first page is empty.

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
