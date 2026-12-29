---
'@osdlc/code-editor': minor
---

`CodeSurface` marks the characters a file can use to hide or reorder its text, such as bidirectional controls and zero-width and tag characters. Each shows as a marker that names it on hover and to a screen reader, and the text itself is unchanged. `codeHiddenCharacters` is the extension, for an editor of your own. If you pass `highlightSpecialChars` with options in `extensions`, take it out: it conflicts with the markers, and the editor can fail to mount.

`codeDiffPlainDocument` lays out hunks for a reader who does not know git: no hunk headers and no end-of-file notes, and a row such as "9 unchanged lines" where lines are left out.
