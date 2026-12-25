# @osdlc/ux

## [Unreleased]

## [0.2.0] - 2026-12-25

### Added

- 9e6d414: `stripEach`, experimental: a template tag for a line made of untrusted values. `` stripEach`${path}: ${error}` `` runs `stripControls` on each value on its own and leaves the template's text as written, so a value that ends in an unfinished escape sequence, such as `ESC ]`, cannot take the rest of the line. `stripEach({ newline: true })` returns a tag that cleans with those options.

### Changed

- 60dee0e: `reveal` and `revealLine`, experimental: untrusted text with each hidden character shown as `\u{XXXX}` (uppercase hex, at least four digits) instead of removed, so `ESC [31m` shows as `\u{001B}[31m`. They cover the C0, DEL and C1 controls, the bidirectional controls, the zero-width characters, the invisible format and filler characters, the line and paragraph separators and the tag characters. `reveal` keeps line feeds and tabs. `revealLine` shows them, and carriage returns, as `\n`, `\t` and `\r`, so the text stays on one line.
- 30b752c: `stripControls` stops an unfinished OSC, DCS, SOS, PM or APC string before a line feed. Before, a string with no BEL or ST took the rest of the text, every line after it included. Now the lines after it stay, as they already did after an unfinished CSI.

## [0.1.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/color@1.1.1

### Fixed

- afcafa4: `displayWidth` counted only the first character of a grapheme cluster. A letter joined by a Devanagari, Tamil or other spacing vowel sign, by a conjunct letter, by Thai or Lao SARA AM or by a halfwidth katakana sound mark counted 1 column where terminals draw 2, so `fitWidth` returned lines wider than the width. Every visible character now counts, except that an emoji sequence, or a modern Hangul syllable written as jamo, still takes 2 in all.

  These characters counted 0 and now count the columns terminals draw: spacing combining marks (Unicode category Mc; nonspacing and enclosing marks still count 0), the soft hyphen, and the Arabic, Syriac and Kaithi signs written before a number or word.

  Fixed: `displayWidth` threw a `RangeError` on a run of millions of combining marks.

## 0.1.1

### Patch Changes

- b835ae4: New `controlPattern(options)`: a global `RegExp` that matches, one character at a time, the control characters `stripControls` removes with the same options, for a filter that must keep the text's length. `stripControls` checks each character against the same set.

## 0.1.0

### Minor Changes

- 9616994: First release. Design tokens for a tool's web page and terminal UI, as data: colors for light and dark, radii and fonts, with every pair in `CONTRAST_PAIRS` (each text color on each background, and the accent label on the accent) at WCAG AA in both themes. `cssSheet()` and `tokensCss` give a sheet of CSS custom properties that follows `prefers-color-scheme` and an explicit `data-theme`, also shipped as `@osdlc/ux/tokens.css`. `detectColorLevel()` decides whether a stream gets color, and how many colors, from `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`, the TTY state and a `--color`/`--no-color` override. The override wins over every variable, and `NO_COLOR` wins over `FORCE_COLOR`. `ansiColors()` gives each token's escape sequences at that level. `stripControls()` removes every terminal control from untrusted text, and `fitWidth()` cuts a line to a number of columns, counting wide characters and combining marks.

### Patch Changes

- Updated dependencies [9616994]
  - @osdlc/color@1.1.0
