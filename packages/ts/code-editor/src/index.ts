export {
  codeDiffDocument,
  codeDiffHunkHeader,
  codeDiffLines,
  codeDiffPlainDocument,
} from './diff.ts'
export type { CodeDiffDocument, CodeDiffHunk, CodeDiffLineKind, CodeDiffRow } from './diff.ts'
export { codeLabelExtension, codeReadOnlyExtension, codeSaveKeymap } from './editing.ts'
export { codeHiddenCharacters } from './hiddenCharacters.ts'
export { codeFileExtension, codeLanguageForPath, loadCodeLanguage } from './languages.ts'
export type { CodeLanguageId } from './languages.ts'
export { codeHighlightStyle, codeSurfaceTheme } from './theme.ts'
export { codeVimExtension } from './vim.ts'
