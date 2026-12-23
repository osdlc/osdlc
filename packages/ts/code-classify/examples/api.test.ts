/**
 * The README's example, written the way a consumer writes it: the package is
 * imported by name.
 */
import { expect, test } from 'vitest'

import { fileRole, languageOf, scanFile } from '@osdlc/code-classify'

test('language, role and line kinds of a TypeScript file', () => {
  const text = "import { a } from './a'\n// note\nexport const b = a\n"
  expect(languageOf('src/a.ts')?.name).toBe('TypeScript')
  expect(fileRole('package-lock.json').role).toBe('generated')
  expect(fileRole('src/a.ts', { text })).toEqual({ role: 'source', reason: 'programming' })
  expect(scanFile('src/a.ts', text).lines.map((l) => l.kind)).toEqual([
    'boilerplate',
    'comment',
    'logic',
  ])
})
