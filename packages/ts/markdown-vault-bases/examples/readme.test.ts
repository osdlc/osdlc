import { join } from 'node:path'
import { expect, test } from 'vitest'

// The README example, run through the package names the way a consumer imports them.
import { queryExpression } from '@osdlc/markdown-vault-bases'
import { scanVault } from '@osdlc/markdown-corpus'

test('README: queryExpression filters a scanned vault', async () => {
  const vault = await scanVault(join(import.meta.dirname, '..', 'tests', 'fixtures', 'basic-vault'))
  const result = queryExpression(vault, 'true')
  expect(result.length).toBe(vault.notes.length)
})
