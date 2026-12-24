/**
 * The file name of the index of one repository at one revision.
 *
 * @experimental
 */
export function indexFileName(repo: string, revision: string): string {
  return `${repo.replace(/[^a-zA-Z0-9.-]+/g, '_')}@${revision.slice(0, 12) || 'worktree'}.sqlite`
}

/**
 * The (sanitised) repository an index file name belongs to.
 *
 * @experimental
 */
export function repoOfIndexFile(fileName: string): string {
  const at = fileName.lastIndexOf('@')
  return fileName.slice(0, at === -1 ? -'.sqlite'.length : at)
}
