# @osdlc/code-editor

## [Unreleased]

## [0.2.0] - 2026-12-29

### Changed

- dcd7164: `CodeSurface` marks the characters a file can use to hide or reorder its text, such as bidirectional controls and zero-width and tag characters. Each shows as a marker that names it on hover and to a screen reader, and the text itself is unchanged. `codeHiddenCharacters` is the extension, for an editor of your own. If you pass `highlightSpecialChars` with options in `extensions`, take it out: it conflicts with the markers, and the editor can fail to mount.

  `codeDiffPlainDocument` lays out hunks for a reader who does not know git: no hunk headers and no end-of-file notes, and a row such as "9 unchanged lines" where lines are left out.

## [0.1.0] - 2026-12-24

First release. A CodeMirror 6 editor for one file's text.

- `@osdlc/code-editor`: grammars picked by file extension and loaded on demand, unified diff lines,
  a theme that reads `--ds-*` CSS variables, and the read-only, label, save-key and vim extensions.
  It needs no framework.
- `@osdlc/code-editor/vue`: `CodeSurface`, the Vue 3 component made of them, with its styles in
  `@osdlc/code-editor/style.css`.
- Every export is experimental.
