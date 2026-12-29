# @osdlc/review-state

## [Unreleased]

## [0.2.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/ref-lease@0.4.5
  - @osdlc/typed-gh@0.23.0
  - @osdlc/rule-review@0.4.24

## [0.2.1] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.2
  - @osdlc/typed-git@0.25.2

### Fixed

- 597b0d0: what `validate-findings`, `from-pr` and `rebuild` read, flags left empty, and the docs.

  - `diffFiles`, and so `validate-findings`, reads a path that git quotes, such as one with an accent. It also counts files that git lists without `---` and `+++` lines: renames, copies, mode changes, binary files and empty files. A changed line that starts with `-- ` or `++ ` is no longer taken for a file name.
  - `parseReviewState`, and so `from-pr`, keeps the underscores and stars in a title that are not emphasis: `parse_args` used to become `parseargs`. In a review body, findings on adjacent lines, such as list items that each end in a marker, no longer share the first one's title, file and line. A `path:line` range such as `src/a.ts:3-5`, a file such as `.gitignore:3`, and a location in brackets or bold are read right, and a URL's host and port are not taken for a file. A reply in either thread of a finding that was posted twice sets its status.
  - `rebuild` refuses a file with a duplicate id, a round that is not a non-negative integer, or a field of the wrong type. It used to write them to the state.
  - An empty `--stale-min` is a usage error. It used to count as 0 and take over any claim. An empty `--repo` is one too. `post` and `comment` used to go to the clone's own repository then.
  - A subcommand named like an inherited property, such as `toString`, is a usage error.
  - When `gh` succeeds but its output cannot be read, the error says so instead of holding only that output.

### Security

- eef0963: on Linux and macOS, outside a clone, the cache repository is a folder that belongs to the current user and that only they can open. A folder that another user made or can open is refused. Before, users who share a temporary folder shared one cache folder with a fixed name. This package no longer uses that old `review-state-git` folder there. You can delete it if no other tool of yours uses it.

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
