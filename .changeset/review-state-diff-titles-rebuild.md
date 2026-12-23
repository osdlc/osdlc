---
'@osdlc/review-state': patch
---

Fixed: what `validate-findings`, `from-pr` and `rebuild` read, flags left empty, and the docs.

- `diffFiles`, and so `validate-findings`, reads a path that git quotes, such as one with an accent. It also counts files that git lists without `---` and `+++` lines: renames, copies, mode changes, binary files and empty files. A changed line that starts with `-- ` or `++ ` is no longer taken for a file name.
- `parseReviewState`, and so `from-pr`, keeps the underscores and stars in a title that are not emphasis: `parse_args` used to become `parseargs`. In a review body, findings on adjacent lines, such as list items that each end in a marker, no longer share the first one's title, file and line. A `path:line` range such as `src/a.ts:3-5`, a file such as `.gitignore:3`, and a location in brackets or bold are read right, and a URL's host and port are not taken for a file. A reply in either thread of a finding that was posted twice sets its status.
- `rebuild` refuses a file with a duplicate id, a round that is not a non-negative integer, or a field of the wrong type. It used to write them to the state.
- An empty `--stale-min` is a usage error. It used to count as 0 and take over any claim. An empty `--repo` is one too. `post` and `comment` used to go to the clone's own repository then.
- A subcommand named like an inherited property, such as `toString`, is a usage error.
- When `gh` succeeds but its output cannot be read, the error says so instead of holding only that output.
