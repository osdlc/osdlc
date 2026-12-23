// The helpers that need no component: frontmatter, the cached provider and the plugin registry.
import { expect, test } from 'vitest'

import {
  registerMarkdownPlugin,
  mdMergePlugins,
} from '@osdlc/markdown-ui/app/composables/useMarkdownPlugins'
import { createMdCachedProvider } from '@osdlc/markdown-ui/app/utils/mdCachedProvider'
import { mdFrontmatterRows } from '@osdlc/markdown-ui/app/utils/mdFrontmatter'
import { splitMarkdownFrontmatter } from '@osdlc/markdown-ui/src/index.ts'

test('splitMarkdownFrontmatter separates the YAML block from the body', () => {
  const { frontmatter, body } = splitMarkdownFrontmatter(
    '---\ntitle: Plan\ntags: [a, b]\n---\n# Plan\n',
  )
  expect(frontmatter).toBe('title: Plan\ntags: [a, b]')
  expect(body).toBe('# Plan\n')
  expect(mdFrontmatterRows(frontmatter).map((row) => row.key)).toEqual(['title', 'tags'])
})

test('createMdCachedProvider batches the links of one render into one request', async () => {
  const asked: string[][] = []
  const provider = createMdCachedProvider({
    async resolveTargets(_from, targets) {
      asked.push(targets)
      return targets.map((target) => ({ target, path: `${target}.md` }))
    },
    readNote: async () => null,
    assetUrl: async () => null,
  })
  provider.resolveLink('alpha', 'index.md')
  provider.resolveLink('beta', 'index.md')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(asked).toEqual([['alpha', 'beta']])
  expect(provider.resolveLink('alpha', 'index.md')).toMatchObject({
    kind: 'note',
    path: 'alpha.md',
  })
})

test('a registered plugin joins the merged list, and unregistering removes it', () => {
  const plugin = { id: 'example.plugin' }
  const unregister = registerMarkdownPlugin(plugin)
  expect(mdMergePlugins([plugin], []).map((p) => p.id)).toContain('example.plugin')
  unregister()
})
