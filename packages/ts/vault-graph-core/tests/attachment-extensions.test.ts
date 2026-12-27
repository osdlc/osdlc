import { test } from 'vitest'
import assert from 'node:assert/strict'
import { ATTACHMENT_EXTENSIONS as authority } from '@osdlc/markdown-link'
import { ATTACHMENT_EXTENSIONS } from '../src/build.ts'

test('build: the attachment list matches the one in @osdlc/markdown-link', () => {
  assert.deepEqual([...ATTACHMENT_EXTENSIONS].sort(), [...authority].sort())
})
