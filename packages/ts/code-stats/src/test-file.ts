import { createGroupClassifier, type FileGroup } from './groups.ts'
import { detectLanguage } from './scan/language.ts'

const classify = createGroupClassifier()

/**
 * Whether a path names a test file, by its name alone: no `.gitattributes`
 * and no content. A test on a documentation path, such as
 * `examples/readme.test.ts`, is one, though reports group it as docs.
 */
export function isTestPath(path: string): boolean {
  const category = detectLanguage(path)?.category ?? null
  return classify({ path, category, attributes: { documentation: false } }) === 'tests'
}

/** Whether a file of a report is a test: grouped as one, or as docs with a test's path. */
export function isTestFile(file: { path: string; group: FileGroup }): boolean {
  return file.group === 'tests' || (file.group === 'docs' && isTestPath(file.path))
}
